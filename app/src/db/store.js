/* ==========================================================================
   A&P Vocab — IndexedDB Store
   ---------------------------------------------------------------------------
   Database: `ap_vocab_db` (version 2)

   Object stores
     srs          keyPath wordId   { wordId, easeFactor, interval, repetitions,
                                     dueDate, lastReviewedAt, lapses, state,
                                     graduationInterval? }
     bookmarks    keyPath wordId   { wordId, createdAt }
     wrongNotes   keyPath wordId   { wordId, wrongCount, lastWrongAt, lastMode }
     dailyStats   keyPath date     { date: 'YYYY-MM-DD', reviewed, learned,
                                     quizCorrect, quizTotal }
     meta         keyPath key      { key, value }   (theme, limits, cachedDataVersion…)
     chunks       keyPath chunkId  { chunkId, sha256, fetchedAt, data }
     studyDays    keyPath dayNumber (v2) { dayNumber, date, mode, subject,
                                     ataChapter, targetCount, flashcardWordIds,
                                     totalEligible, shortChapterDone, cursor,
                                     viewedWordIds, reviewedWordIds, completed,
                                     createdAt, updatedAt }

   All id-keyed collections are returned as `Map`s so the engines can do
   O(1) lookups while scanning 10,000 index entries.
   ========================================================================== */

export const DB_NAME = 'ap_vocab_db';
export const DB_VERSION = 2;
export const SCHEMA_VERSION = 2;

export const STORE = Object.freeze({
  SRS: 'srs',
  BOOKMARKS: 'bookmarks',
  WRONG_NOTES: 'wrongNotes',
  DAILY_STATS: 'dailyStats',
  META: 'meta',
  CHUNKS: 'chunks',
  STUDY_DAYS: 'studyDays',
});

export const STORE_NAMES = Object.freeze(Object.values(STORE));

/** Factory for a brand-new (never-reviewed) SRS card. */
export const SRS_STATES = Object.freeze({
  NEW: 'new',
  LEARNING: 'learning',
  REVIEW: 'review',
  RELEARNING: 'relearning',
});

export const DEFAULT_SETTINGS = Object.freeze({
  theme: 'system', // 'system' | 'light' | 'dark'
  dailyNewLimit: 20,
  dailyReviewLimit: 200,
  /* Daily Study Plan (v2) — flashcard deck generation. */
  flashcardPlanMode: 'shuffle', // 'shuffle' | 'section'
  flashcardPlanSubject: 'ALL',
  flashcardPlanAta: 'ALL',
  autoPlayNext: false,
  shuffleQuiz: true,
  cachedDataVersion: null,
  lastBackupAt: null,
});

/* --------------------------------------------------------------------------
   Connection
   -------------------------------------------------------------------------- */

let dbPromise = null;

export function isSupported() {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

/** Opens (and memoises) the database connection. */
export function openDatabase() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    if (!isSupported()) {
      reject(new Error('이 브라우저는 IndexedDB를 지원하지 않습니다.'));
      return;
    }

    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }

    request.onupgradeneeded = (event) => {
      const db = request.result;
      const tx = request.transaction;
      const oldVersion = event.oldVersion || 0;

      if (oldVersion < 1 || !db.objectStoreNames.contains(STORE.SRS)) {
        const srs = db.createObjectStore(STORE.SRS, { keyPath: 'wordId' });
        srs.createIndex('byDue', 'dueDate', { unique: false });
        srs.createIndex('byState', 'state', { unique: false });
      }
      if (oldVersion < 1 || !db.objectStoreNames.contains(STORE.BOOKMARKS)) {
        db.createObjectStore(STORE.BOOKMARKS, { keyPath: 'wordId' });
      }
      if (oldVersion < 1 || !db.objectStoreNames.contains(STORE.WRONG_NOTES)) {
        const wrong = db.createObjectStore(STORE.WRONG_NOTES, { keyPath: 'wordId' });
        wrong.createIndex('byCount', 'wrongCount', { unique: false });
      }
      if (oldVersion < 1 || !db.objectStoreNames.contains(STORE.DAILY_STATS)) {
        db.createObjectStore(STORE.DAILY_STATS, { keyPath: 'date' });
      }
      if (oldVersion < 1 || !db.objectStoreNames.contains(STORE.META)) {
        db.createObjectStore(STORE.META, { keyPath: 'key' });
      }
      if (oldVersion < 1 || !db.objectStoreNames.contains(STORE.CHUNKS)) {
        const chunks = db.createObjectStore(STORE.CHUNKS, { keyPath: 'chunkId' });
        chunks.createIndex('byFetchedAt', 'fetchedAt', { unique: false });
      }
      /* v2 — non-destructive upgrade: add the Daily Study Plan store. */
      if (oldVersion < 2 || !db.objectStoreNames.contains(STORE.STUDY_DAYS)) {
        const days = db.createObjectStore(STORE.STUDY_DAYS, { keyPath: 'dayNumber' });
        days.createIndex('byDate', 'date', { unique: false });
      }

      if (typeof tx === 'object' && tx && typeof tx.done === 'function') {
        // Firefox-only convenience; ignored elsewhere.
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('IndexedDB open 실패'));
    request.onblocked = () =>
      reject(new Error('IndexedDB 업그레이드 중 다른 탭이 연결을 닫지 않았습니다.'));
  });

  return dbPromise;
}

/** Closes the connection (mainly useful for tests). */
export async function closeDatabase() {
  if (!dbPromise) return;
  const db = await dbPromise.catch(() => null);
  dbPromise = null;
  if (db) db.close();
}

/* --------------------------------------------------------------------------
   Low-level helpers
   -------------------------------------------------------------------------- */

function runRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Runs `work(store, tx)` inside a transaction.
 * @param {string|string[]} storeNames
 * @param {IDBTransactionMode} mode
 * @param {(store: IDBObjectStore, tx: IDBTransaction) => any} work
 */
export async function withStore(storeNames, mode, work) {
  const db = await openDatabase();
  const names = Array.isArray(storeNames) ? storeNames : [storeNames];
  const tx = db.transaction(names, mode);

  let workResult;
  try {
    const stores = names.map((n) => tx.objectStore(n));
    workResult = stores.length === 1 ? work(stores[0], tx) : work(stores, tx);
  } catch (err) {
    try {
      tx.abort();
    } catch (_) {
      /* already aborting */
    }
    throw err;
  }

  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(workResult);
    tx.onabort = () => reject(tx.error || new Error('트랜잭션이 중단되었습니다.'));
    tx.onerror = () => reject(tx.error || new Error('트랜잭션 오류가 발생했습니다.'));
    if (workResult && typeof workResult.then === 'function') {
      workResult.catch((err) => {
        try {
          tx.abort();
        } catch (_) {
          /* already aborting */
        }
        reject(err);
      });
    }
  });
}

/* --------------------------------------------------------------------------
   Generic CRUD
   -------------------------------------------------------------------------- */

export async function get(storeName, key) {
  return withStore(storeName, 'readonly', (store) => runRequest(store.get(key)));
}

export async function getAll(storeName) {
  return withStore(storeName, 'readonly', (store) => runRequest(store.getAll()));
}

export async function getAllKeys(storeName) {
  return withStore(storeName, 'readonly', (store) => runRequest(store.getAllKeys()));
}

export async function getAllValues(storeName) {
  return withStore(storeName, 'readonly', (store) => runRequest(store.getAll()));
}

export async function put(storeName, value) {
  return withStore(storeName, 'readwrite', (store) => runRequest(store.put(value)));
}

export async function putMany(storeName, values) {
  if (!Array.isArray(values) || values.length === 0) return;
  return withStore(storeName, 'readwrite', (store) =>
    Promise.all(values.map((v) => runRequest(store.put(v)))).then(() => undefined)
  );
}

export async function remove(storeName, key) {
  return withStore(storeName, 'readwrite', (store) => runRequest(store.delete(key)));
}

export async function removeMany(storeName, keys) {
  if (!Array.isArray(keys) || keys.length === 0) return;
  return withStore(storeName, 'readwrite', (store) =>
    Promise.all(keys.map((k) => runRequest(store.delete(k)))).then(() => undefined)
  );
}

export async function clear(storeName) {
  return withStore(storeName, 'readwrite', (store) => runRequest(store.clear()));
}

export async function count(storeName) {
  return withStore(storeName, 'readonly', (store) => runRequest(store.count()));
}

/** Returns a Map keyed by `keyField` for every record in the store. */
export async function getAllAsMap(storeName, keyField) {
  const rows = await getAll(storeName);
  const map = new Map();
  for (const row of rows || []) {
    if (row && row[keyField] !== undefined && row[keyField] !== null) {
      map.set(row[keyField], row);
    }
  }
  return map;
}

/* --------------------------------------------------------------------------
   SRS records
   -------------------------------------------------------------------------- */

/** A never-reviewed card skeleton (does not touch the database). */
export function emptySrsRecord(wordId) {
  return {
    wordId,
    easeFactor: 2.5,
    interval: 0,
    repetitions: 0,
    dueDate: null,
    lastReviewedAt: null,
    lapses: 0,
    state: SRS_STATES.NEW,
  };
}

export async function getSrs(wordId) {
  return get(STORE.SRS, wordId);
}

export async function saveSrs(record) {
  if (!record || !record.wordId) throw new Error('SRS 레코드에 wordId가 필요합니다.');
  return put(STORE.SRS, record);
}

export async function saveSrsMany(records) {
  return putMany(STORE.SRS, records);
}

export async function deleteSrs(wordId) {
  return remove(STORE.SRS, wordId);
}

/** @returns {Promise<Map<string, object>>} wordId -> SRS record */
export async function getAllSrs() {
  return getAllAsMap(STORE.SRS, 'wordId');
}

/** @returns {Promise<Map<string, object>>} wordId -> SRS record, due now or earlier */
export async function getDueSrs(now = Date.now()) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE.SRS, 'readonly');
    const index = tx.objectStore(STORE.SRS).index('byDue');
    const range = IDBKeyRange.upperBound(new Date(now).toISOString());
    const out = new Map();
    const request = index.openCursor(range);
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        out.set(cursor.value.wordId, cursor.value);
        cursor.continue();
      } else {
        resolve(out);
      }
    };
    request.onerror = () => reject(request.error);
  });
}

/* --------------------------------------------------------------------------
   Bookmarks
   -------------------------------------------------------------------------- */

export async function isBookmarked(wordId) {
  const row = await get(STORE.BOOKMARKS, wordId);
  return Boolean(row);
}

export async function setBookmark(wordId, on = true, now = Date.now()) {
  if (on) {
    await put(STORE.BOOKMARKS, { wordId, createdAt: new Date(now).toISOString() });
    return true;
  }
  await remove(STORE.BOOKMARKS, wordId);
  return false;
}

export async function toggleBookmark(wordId, now = Date.now()) {
  const current = await isBookmarked(wordId);
  return setBookmark(wordId, !current, now);
}

/** @returns {Promise<Map<string, {wordId:string,createdAt:string}>>} */
export async function getAllBookmarks() {
  return getAllAsMap(STORE.BOOKMARKS, 'wordId');
}

/* --------------------------------------------------------------------------
   Wrong-answer notes
   -------------------------------------------------------------------------- */

export async function recordWrong(wordId, mode = null, now = Date.now()) {
  if (!wordId) throw new Error('recordWrong: wordId가 필요합니다.');
  const existing = await get(STORE.WRONG_NOTES, wordId);
  const iso = new Date(now).toISOString();
  const next = {
    wordId,
    wrongCount: (existing?.wrongCount || 0) + 1,
    lastWrongAt: iso,
    lastMode: mode ?? existing?.lastMode ?? null,
    ...(existing?.firstWrongAt ? { firstWrongAt: existing.firstWrongAt } : {}),
  };
  if (!existing) next.firstWrongAt = iso;
  await put(STORE.WRONG_NOTES, next);
  return next;
}

export async function clearWrong(wordId) {
  return remove(STORE.WRONG_NOTES, wordId);
}

/** @returns {Promise<Map<string, object>>} */
export async function getAllWrongNotes() {
  return getAllAsMap(STORE.WRONG_NOTES, 'wordId');
}

/* --------------------------------------------------------------------------
   Daily statistics
   -------------------------------------------------------------------------- */

/** Local-time `YYYY-MM-DD` key. */
export function dateKey(input = new Date()) {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) throw new Error('invalid date: ' + input);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function todayKey(now = Date.now()) {
  return dateKey(new Date(now));
}

export function emptyDailyStats(date) {
  return { date, reviewed: 0, learned: 0, quizCorrect: 0, quizTotal: 0 };
}

export async function getDailyStats(date = todayKey()) {
  const row = await get(STORE.DAILY_STATS, date);
  return row ? { ...emptyDailyStats(date), ...row } : emptyDailyStats(date);
}

/**
 * Adds `patch` counters to the given day.
 * @param {string} date YYYY-MM-DD
 * @param {{reviewed?:number, learned?:number, quizCorrect?:number, quizTotal?:number}} patch
 */
export async function bumpDailyStats(date = todayKey(), patch = {}) {
  const current = await getDailyStats(date);
  const next = {
    date,
    reviewed: current.reviewed + (Number(patch.reviewed) || 0),
    learned: current.learned + (Number(patch.learned) || 0),
    quizCorrect: current.quizCorrect + (Number(patch.quizCorrect) || 0),
    quizTotal: current.quizTotal + (Number(patch.quizTotal) || 0),
  };
  await put(STORE.DAILY_STATS, next);
  return next;
}

/** @returns {Promise<Array<object>>} ascending by date, inclusive range. */
export async function getDailyStatsRange(fromDate, toDate) {
  const rows = await getAll(STORE.DAILY_STATS);
  return (rows || [])
    .filter((r) => r.date >= fromDate && r.date <= toDate)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** Consecutive days (ending today or yesterday) with any recorded activity. */
export async function getStreakDays(now = Date.now()) {
  const rows = await getAll(STORE.DAILY_STATS);
  const active = new Set(
    (rows || [])
      .filter((r) => (r.reviewed || 0) + (r.quizTotal || 0) + (r.learned || 0) > 0)
      .map((r) => r.date)
  );
  if (active.size === 0) return 0;

  let streak = 0;
  const cursor = new Date(now);
  // Allow the streak to still be alive if today has no activity yet.
  if (!active.has(dateKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  for (;;) {
    const key = dateKey(cursor);
    if (!active.has(key)) break;
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

/* --------------------------------------------------------------------------
   Study days (Daily Study Plan — v2)
   -------------------------------------------------------------------------- */

/** Normalises a raw study-day record so every stored row has the same shape. */
export function normalizeStudyDay(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const strArray = (value) =>
    Array.isArray(value)
      ? [...new Set(value.filter((v) => v !== null && v !== undefined && v !== '').map(String))]
      : [];
  return {
    dayNumber: Math.max(1, Math.trunc(Number(source.dayNumber)) || 1),
    date: typeof source.date === 'string' ? source.date : '',
    mode: source.mode === 'section' ? 'section' : 'shuffle',
    subject: typeof source.subject === 'string' && source.subject ? source.subject : 'ALL',
    ataChapter:
      typeof source.ataChapter === 'string' && source.ataChapter ? source.ataChapter : 'ALL',
    targetCount: Math.max(1, Math.trunc(Number(source.targetCount)) || 20),
    flashcardWordIds: strArray(source.flashcardWordIds),
    totalEligible: Math.max(0, Math.trunc(Number(source.totalEligible)) || 0),
    shortChapterDone: Boolean(source.shortChapterDone),
    exhausted: Boolean(source.exhausted),
    cursor: Math.max(0, Math.trunc(Number(source.cursor)) || 0),
    viewedWordIds: strArray(source.viewedWordIds),
    reviewedWordIds: strArray(source.reviewedWordIds),
    completed: Boolean(source.completed),
    createdAt:
      typeof source.createdAt === 'string' ? source.createdAt : new Date().toISOString(),
    updatedAt:
      typeof source.updatedAt === 'string' ? source.updatedAt : new Date().toISOString(),
  };
}

/** @param {number} dayNumber @returns {Promise<object|null>} */
export async function getStudyDay(dayNumber) {
  const key = Number(dayNumber);
  if (!Number.isFinite(key)) return null;
  const row = await get(STORE.STUDY_DAYS, key);
  return row === undefined ? null : row;
}

/** @param {string} date YYYY-MM-DD @returns {Promise<object|null>} */
export async function getStudyDayByDate(date) {
  if (typeof date !== 'string' || !date) return null;
  const rows = await getAll(STORE.STUDY_DAYS);
  return (rows || []).find((row) => row && row.date === date) || null;
}

/** @returns {Promise<Array<object>>} ascending by dayNumber. */
export async function getAllStudyDays() {
  const rows = await getAll(STORE.STUDY_DAYS);
  return (rows || [])
    .filter((row) => row && row.dayNumber !== undefined && row.dayNumber !== null)
    .sort((a, b) => (Number(a.dayNumber) || 0) - (Number(b.dayNumber) || 0));
}

/** @returns {Promise<object>} the normalised record that was stored. */
export async function saveStudyDay(record) {
  if (!record || record.dayNumber === undefined || record.dayNumber === null) {
    throw new Error('saveStudyDay: dayNumber가 필요합니다.');
  }
  const next = normalizeStudyDay(record);
  await put(STORE.STUDY_DAYS, next);
  return next;
}

export async function deleteStudyDay(dayNumber) {
  const key = Number(dayNumber);
  if (!Number.isFinite(key)) return;
  return remove(STORE.STUDY_DAYS, key);
}

/**
 * Appends `wordId` uniquely to the given date's `reviewedWordIds`.
 * Returns null (and writes nothing) when no study day exists for `date` —
 * callers create the day first (see engine/dailyPlan.js).
 *
 * @param {string} date YYYY-MM-DD
 * @param {string} wordId
 * @returns {Promise<object|null>} the updated record, or null
 */
export async function recordStudyDayReview(date, wordId) {
  if (typeof date !== 'string' || !date) throw new Error('recordStudyDayReview: date가 필요합니다.');
  if (!wordId) throw new Error('recordStudyDayReview: wordId가 필요합니다.');
  const existing = await getStudyDayByDate(date);
  if (!existing) return null;
  const ids = Array.isArray(existing.reviewedWordIds) ? existing.reviewedWordIds.map(String) : [];
  if (ids.includes(String(wordId))) return existing;
  const next = {
    ...existing,
    reviewedWordIds: [...ids, String(wordId)],
    updatedAt: new Date().toISOString(),
  };
  await put(STORE.STUDY_DAYS, next);
  return next;
}

/* --------------------------------------------------------------------------
   Settings (meta store)
   -------------------------------------------------------------------------- */

export async function getSetting(key, fallback) {
  const row = await get(STORE.META, key);
  if (!row) return fallback;
  return Object.prototype.hasOwnProperty.call(row, 'value') ? row.value : fallback;
}

export async function setSetting(key, value) {
  await put(STORE.META, { key, value });
  return value;
}

export async function setSettings(patch = {}) {
  const entries = Object.entries(patch).map(([key, value]) => ({ key, value }));
  await putMany(STORE.META, entries);
  return getAllSettings();
}

/** @returns {Promise<object>} merged DEFAULT_SETTINGS + stored overrides */
export async function getAllSettings() {
  const rows = await getAll(STORE.META);
  const stored = {};
  for (const row of rows || []) {
    if (row && typeof row.key === 'string') stored[row.key] = row.value;
  }
  return { ...DEFAULT_SETTINGS, ...stored };
}

/* --------------------------------------------------------------------------
   Chunk cache (offline vocabulary data)
   -------------------------------------------------------------------------- */

export async function getChunk(chunkId) {
  const row = await get(STORE.CHUNKS, chunkId);
  return row ? row.data : null;
}

export async function saveChunk(chunkId, data, sha256 = null, now = Date.now()) {
  await put(STORE.CHUNKS, {
    chunkId,
    sha256: sha256 || null,
    fetchedAt: new Date(now).toISOString(),
    data,
  });
  return chunkId;
}

/** @returns {Promise<Map<string, object>>} chunkId -> parsed chunk data */
export async function getAllChunks() {
  const rows = await getAll(STORE.CHUNKS);
  const map = new Map();
  for (const row of rows || []) {
    if (row && row.chunkId) map.set(row.chunkId, row.data);
  }
  return map;
}

export async function chunkCacheInfo() {
  const rows = await getAll(STORE.CHUNKS);
  const list = (rows || []).map((r) => ({
    chunkId: r.chunkId,
    sha256: r.sha256 || null,
    fetchedAt: r.fetchedAt || null,
    words: r.data && typeof r.data === 'object' ? Object.keys(r.data).length : 0,
  }));
  return { count: list.length, chunks: list };
}

/* --------------------------------------------------------------------------
   Aggregate summary used by the dashboard
   -------------------------------------------------------------------------- */

export async function getSummaryStats({ now = Date.now(), totalWords = 0 } = {}) {
  const isoNow = new Date(now).toISOString();
  const [srsMap, bookmarks, wrongNotes, today, streak] = await Promise.all([
    getAllSrs(),
    getAllBookmarks(),
    getAllWrongNotes(),
    getDailyStats(todayKey(now)),
    getStreakDays(now),
  ]);

  let due = 0;
  let learning = 0;
  let review = 0;
  let relearning = 0;
  let mature = 0;
  for (const rec of srsMap.values()) {
    if (rec.state === SRS_STATES.REVIEW) {
      review++;
      if ((rec.interval || 0) >= 21) mature++;
    } else if (rec.state === SRS_STATES.LEARNING) learning++;
    else if (rec.state === SRS_STATES.RELEARNING) relearning++;
    if (rec.dueDate && rec.dueDate <= isoNow) due++;
  }

  const studied = srsMap.size;
  return {
    totalWords,
    studied,
    untouched: Math.max(0, totalWords - studied),
    due,
    learning: learning + relearning,
    review,
    mature,
    bookmarked: bookmarks.size,
    wrong: wrongNotes.size,
    today,
    streak,
    progressPercent: totalWords > 0 ? Math.round((studied / totalWords) * 100) : 0,
  };
}

/* --------------------------------------------------------------------------
   Backup / Restore
   -------------------------------------------------------------------------- */

function toPlainObject(map) {
  const out = {};
  for (const [k, v] of map.entries()) out[k] = v;
  return out;
}

function isPlainObject(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.prototype.toString.call(value) === '[object Object]'
  );
}

/** Normalises `{ obj } | [ {..}, {..} ] | Map` into a plain object. */
function asRecordCollection(value) {
  if (!value) return {};
  if (value instanceof Map) return toPlainObject(value);
  if (Array.isArray(value)) {
    const out = {};
    for (const item of value) {
      if (isPlainObject(item)) {
        const key = item.wordId ?? item.date ?? item.key ?? item.chunkId ?? item.dayNumber;
        if (key !== undefined && key !== null) out[String(key)] = item;
      }
    }
    return out;
  }
  if (isPlainObject(value)) return value;
  return null;
}

/**
 * Serialises every user-owned store into a portable JSON document.
 * @returns {Promise<object>} { schemaVersion, exportedAt, app, srs, bookmarks,
 *   wrongNotes, dailyStats, studyDays, settings }
 */
export async function exportBackup() {
  const [srs, bookmarks, wrongNotes, dailyStats, studyDays, settings] = await Promise.all([
    getAll(STORE.SRS),
    getAll(STORE.BOOKMARKS),
    getAll(STORE.WRONG_NOTES),
    getAll(STORE.DAILY_STATS),
    getAll(STORE.STUDY_DAYS),
    getAllSettings(),
  ]);

  return {
    schemaVersion: SCHEMA_VERSION,
    app: 'ap-vocab',
    exportedAt: new Date().toISOString(),
    counts: {
      srs: srs.length,
      bookmarks: bookmarks.length,
      wrongNotes: wrongNotes.length,
      dailyStats: dailyStats.length,
      studyDays: studyDays.length,
    },
    srs: srs.reduce((acc, r) => ((acc[r.wordId] = r), acc), {}),
    bookmarks: bookmarks.reduce((acc, r) => ((acc[r.wordId] = r), acc), {}),
    wrongNotes: wrongNotes.reduce((acc, r) => ((acc[r.wordId] = r), acc), {}),
    dailyStats: dailyStats.reduce((acc, r) => ((acc[r.date] = r), acc), {}),
    studyDays: studyDays.reduce((acc, r) => ((acc[String(r.dayNumber)] = r), acc), {}),
    settings: settings || {},
  };
}

/** Throws a descriptive error when `payload` is not a valid backup document. */
export function validateBackup(payload) {
  if (!isPlainObject(payload)) {
    throw new Error('백업 파일 형식이 올바르지 않습니다 (JSON 객체가 아닙니다).');
  }
  if (payload.app && payload.app !== 'ap-vocab') {
    throw new Error('이 파일은 A&P Vocab 백업이 아닙니다.');
  }
  if (typeof payload.schemaVersion !== 'number') {
    throw new Error('schemaVersion이 없습니다 — 호환되지 않는 백업입니다.');
  }
  if (payload.schemaVersion > SCHEMA_VERSION) {
    throw new Error(
      `백업 스키마 버전(v${payload.schemaVersion})이 이 앱(v${SCHEMA_VERSION})보다 최신입니다.`
    );
  }

  const collections = {};
  for (const name of ['srs', 'bookmarks', 'wrongNotes', 'dailyStats']) {
    const normalised = asRecordCollection(payload[name]);
    if (normalised === null) {
      throw new Error(`백업의 '${name}' 항목 형식이 올바르지 않습니다.`);
    }
    collections[name] = normalised;
  }

  /* studyDays exists from schemaVersion 2 on; legacy v1 documents simply
     do not carry it (treated as an empty plan history). */
  let studyDays = {};
  if (payload.studyDays !== undefined && payload.studyDays !== null) {
    const normalised = asRecordCollection(payload.studyDays);
    if (normalised === null) {
      throw new Error("백업의 'studyDays' 항목 형식이 올바르지 않습니다.");
    }
    studyDays = normalised;
  }

  if (payload.settings !== undefined && payload.settings !== null) {
    if (!isPlainObject(payload.settings)) {
      throw new Error("백업의 'settings' 항목 형식이 올바르지 않습니다.");
    }
  }

  return {
    schemaVersion: payload.schemaVersion,
    exportedAt: typeof payload.exportedAt === 'string' ? payload.exportedAt : null,
    srs: collections.srs,
    bookmarks: collections.bookmarks,
    wrongNotes: collections.wrongNotes,
    dailyStats: collections.dailyStats,
    studyDays,
    settings: isPlainObject(payload.settings) ? payload.settings : {},
  };
}

const NEWER_WINS = (a, b) => String(b.lastReviewedAt || '') > String(a.lastReviewedAt || '');

/**
 * Imports a backup document.
 * @param {object} payload result of exportBackup() or a parsed JSON file
 * @param {{ mode?: 'merge'|'replace', now?: number }} options
 * @returns {Promise<object>} import summary
 */
export async function importBackup(payload, options = {}) {
  const mode = options.mode === 'replace' ? 'replace' : 'merge';
  const now = options.now || Date.now();
  const startedAt = new Date(now).toISOString();

  const valid = validateBackup(payload);

  const skipped = { srs: 0, bookmarks: 0, wrongNotes: 0, dailyStats: 0, studyDays: 0, settings: 0 };
  const imported = { srs: 0, bookmarks: 0, wrongNotes: 0, dailyStats: 0, studyDays: 0, settings: 0 };

  if (mode === 'replace') {
    await Promise.all([
      clear(STORE.SRS),
      clear(STORE.BOOKMARKS),
      clear(STORE.WRONG_NOTES),
      clear(STORE.DAILY_STATS),
      clear(STORE.META),
      clear(STORE.STUDY_DAYS),
    ]);
  }

  /* --- SRS ------------------------------------------------------------- */
  const srsRecords = [];
  for (const [wordId, raw] of Object.entries(valid.srs)) {
    if (!isPlainObject(raw)) {
      skipped.srs++;
      continue;
    }
    const record = {
      wordId: String(raw.wordId ?? wordId),
      easeFactor: Number.isFinite(+raw.easeFactor) ? Math.min(3.5, Math.max(1.3, +raw.easeFactor)) : 2.5,
      interval: Number.isFinite(+raw.interval) ? Math.max(0, +raw.interval) : 0,
      repetitions: Number.isFinite(+raw.repetitions) ? Math.max(0, Math.trunc(+raw.repetitions)) : 0,
      dueDate: typeof raw.dueDate === 'string' ? raw.dueDate : null,
      lastReviewedAt: typeof raw.lastReviewedAt === 'string' ? raw.lastReviewedAt : null,
      lapses: Number.isFinite(+raw.lapses) ? Math.max(0, Math.trunc(+raw.lapses)) : 0,
      state: Object.values(SRS_STATES).includes(raw.state) ? raw.state : SRS_STATES.NEW,
    };
    if (Number.isFinite(+raw.graduationInterval)) {
      record.graduationInterval = Math.max(0, +raw.graduationInterval);
    }
    srsRecords.push(record);
  }

  if (mode === 'merge' && srsRecords.length) {
    const existing = await getAllSrs();
    const merged = srsRecords.filter((incoming) => {
      const current = existing.get(incoming.wordId);
      if (!current) return true;
      if (!NEWER_WINS(current, incoming)) {
        skipped.srs++;
        return false;
      }
      return true;
    });
    // Replace the whole set in one transaction.
    await putMany(STORE.SRS, merged);
    imported.srs = merged.length;
  } else {
    await putMany(STORE.SRS, srsRecords);
    imported.srs = srsRecords.length;
  }

  /* --- Bookmarks (union; earliest createdAt wins) ----------------------- */
  const bookmarkRows = [];
  for (const [wordId, raw] of Object.entries(valid.bookmarks)) {
    if (!isPlainObject(raw)) {
      skipped.bookmarks++;
      continue;
    }
    bookmarkRows.push({
      wordId: String(raw.wordId ?? wordId),
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date(now).toISOString(),
    });
  }
  if (mode === 'merge' && bookmarkRows.length) {
    const existing = await getAllBookmarks();
    const merged = bookmarkRows.filter((row) => {
      const current = existing.get(row.wordId);
      if (!current) return true;
      return String(current.createdAt || '') > String(row.createdAt || '');
    });
    await putMany(STORE.BOOKMARKS, merged);
    imported.bookmarks = merged.length;
  } else {
    await putMany(STORE.BOOKMARKS, bookmarkRows);
    imported.bookmarks = bookmarkRows.length;
  }

  /* --- Wrong notes (higher wrongCount / newer lastWrongAt wins) --------- */
  const wrongRows = [];
  for (const [wordId, raw] of Object.entries(valid.wrongNotes)) {
    if (!isPlainObject(raw)) {
      skipped.wrongNotes++;
      continue;
    }
    wrongRows.push({
      wordId: String(raw.wordId ?? wordId),
      wrongCount: Number.isFinite(+raw.wrongCount) ? Math.max(0, Math.trunc(+raw.wrongCount)) : 0,
      lastWrongAt: typeof raw.lastWrongAt === 'string' ? raw.lastWrongAt : new Date(now).toISOString(),
      lastMode: typeof raw.lastMode === 'string' ? raw.lastMode : null,
      ...(raw.firstWrongAt ? { firstWrongAt: raw.firstWrongAt } : {}),
    });
  }
  if (mode === 'merge' && wrongRows.length) {
    const existing = await getAllWrongNotes();
    const merged = wrongRows.map((row) => {
      const current = existing.get(row.wordId);
      if (!current) return row;
      if ((current.wrongCount || 0) > (row.wrongCount || 0)) return current;
      if (
        (current.wrongCount || 0) === (row.wrongCount || 0) &&
        String(current.lastWrongAt || '') > String(row.lastWrongAt || '')
      ) {
        return current;
      }
      return row;
    });
    await putMany(STORE.WRONG_NOTES, merged);
    imported.wrongNotes = merged.length;
  } else {
    await putMany(STORE.WRONG_NOTES, wrongRows);
    imported.wrongNotes = wrongRows.length;
  }

  /* --- Daily stats (field-wise max) ------------------------------------- */
  const dailyRows = [];
  for (const [date, raw] of Object.entries(valid.dailyStats)) {
    if (!isPlainObject(raw) || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      skipped.dailyStats++;
      continue;
    }
    dailyRows.push({
      date: String(date),
      reviewed: Number.isFinite(+raw.reviewed) ? Math.max(0, Math.trunc(+raw.reviewed)) : 0,
      learned: Number.isFinite(+raw.learned) ? Math.max(0, Math.trunc(+raw.learned)) : 0,
      quizCorrect: Number.isFinite(+raw.quizCorrect) ? Math.max(0, Math.trunc(+raw.quizCorrect)) : 0,
      quizTotal: Number.isFinite(+raw.quizTotal) ? Math.max(0, Math.trunc(+raw.quizTotal)) : 0,
    });
  }
  if (mode === 'merge' && dailyRows.length) {
    const existing = await getAll(STORE.DAILY_STATS);
    const byDate = new Map((existing || []).map((r) => [r.date, r]));
    const merged = dailyRows.map((row) => {
      const current = byDate.get(row.date);
      if (!current) return row;
      return {
        date: row.date,
        reviewed: Math.max(current.reviewed || 0, row.reviewed),
        learned: Math.max(current.learned || 0, row.learned),
        quizCorrect: Math.max(current.quizCorrect || 0, row.quizCorrect),
        quizTotal: Math.max(current.quizTotal || 0, row.quizTotal),
      };
    });
    await putMany(STORE.DAILY_STATS, merged);
    imported.dailyStats = merged.length;
  } else {
    await putMany(STORE.DAILY_STATS, dailyRows);
    imported.dailyStats = dailyRows.length;
  }

  /* --- Study days (replace: full swap · merge: more progressed / newer wins) */
  const studyRows = [];
  for (const [key, raw] of Object.entries(valid.studyDays)) {
    if (!isPlainObject(raw)) {
      skipped.studyDays++;
      continue;
    }
    const dayNumber = Math.trunc(Number(raw.dayNumber ?? key));
    if (!Number.isFinite(dayNumber) || dayNumber < 1) {
      skipped.studyDays++;
      continue;
    }
    studyRows.push(normalizeStudyDay({ ...raw, dayNumber }));
  }
  if (studyRows.length) {
    if (mode === 'merge') {
      const existing = await getAll(STORE.STUDY_DAYS);
      const byNumber = new Map((existing || []).map((row) => [Number(row.dayNumber), row]));
      const progressOf = (row) =>
        (Array.isArray(row.viewedWordIds) ? row.viewedWordIds.length : 0) +
        (Array.isArray(row.reviewedWordIds) ? row.reviewedWordIds.length : 0);
      const winners = studyRows.filter((row) => {
        const current = byNumber.get(row.dayNumber);
        if (!current) return true;
        if (progressOf(row) > progressOf(current)) return true;
        if (
          progressOf(row) === progressOf(current) &&
          String(row.updatedAt || '') > String(current.updatedAt || '')
        ) {
          return true;
        }
        return false;
      });
      await putMany(STORE.STUDY_DAYS, winners);
      imported.studyDays = winners.length;
    } else {
      await putMany(STORE.STUDY_DAYS, studyRows);
      imported.studyDays = studyRows.length;
    }
  }

  /* --- Settings --------------------------------------------------------- */
  const settingEntries = Object.entries(valid.settings)
    .filter(([key]) => typeof key === 'string' && key.length > 0)
    .map(([key, value]) => ({ key, value }));
  if (settingEntries.length) {
    await putMany(STORE.META, settingEntries);
    imported.settings = settingEntries.length;
  }

  return {
    mode,
    schemaVersion: valid.schemaVersion,
    sourceExportedAt: valid.exportedAt,
    importedAt: new Date().toISOString(),
    startedAt,
    imported,
    skipped,
    total:
      imported.srs +
      imported.bookmarks +
      imported.wrongNotes +
      imported.dailyStats +
      imported.studyDays +
      imported.settings,
  };
}

/** Wipes all user data (keeps the cached vocabulary chunks unless asked). */
export async function resetAll({ keepChunks = true } = {}) {
  const targets = keepChunks
    ? [STORE.SRS, STORE.BOOKMARKS, STORE.WRONG_NOTES, STORE.DAILY_STATS, STORE.META, STORE.STUDY_DAYS]
    : STORE_NAMES;
  await Promise.all(targets.map((name) => clear(name)));
  return { cleared: targets };
}

/** Small helper used by the Settings view / tests. */
export async function databaseInfo() {
  const info = { name: DB_NAME, version: DB_VERSION, schemaVersion: SCHEMA_VERSION, stores: {} };
  for (const name of STORE_NAMES) {
    info.stores[name] = await count(name);
  }
  return info;
}