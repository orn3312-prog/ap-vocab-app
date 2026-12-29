/* ==========================================================================
   A&P Vocab — Fast Search & Filter Engine (pure)
   ---------------------------------------------------------------------------
   Operates on the compact `index.json` array:
     { i, t, x, y, s[], a, p, k, r, c }

   Normalised lowercase lookup fields are built ONCE when the engine is
   created, so a query over 10,000 entries stays in the low-milliseconds
   range (see app/tests/engine-test.html for the benchmark).
   ========================================================================== */

export const SUBJECTS = Object.freeze(['ALL', 'General', 'Airframe', 'Powerplant']);
/* Kept in sync with pipeline/schema.py — TYPES / TIERS. */
export const TYPES = Object.freeze(['ALL', 'term', 'acronym', 'tool', 'regulation', 'phrase']);
export const TIERS = Object.freeze(['ALL', 'core', 'standard', 'advanced']);
export const STUDY_STATUSES = Object.freeze([
  'ALL',
  'new',
  'learning',
  'review',
  'bookmarked',
  'wrong',
]);

/** Ranking weights, highest wins. */
export const RANK = Object.freeze({
  EXACT_TERM: 10000,
  EXACT_EXPANSION: 9800,
  EXACT_KO: 9600,
  PREFIX_TERM: 9000,
  PREFIX_WORD: 8000,
  PREFIX_EXPANSION: 7000,
  PREFIX_KO: 6500,
  ATA: 6000,
  TYPE: 5500,
  SUB_TERM: 5000,
  SUB_KO: 4000,
  SUB_EXPANSION: 3500,
  SUB_TOPIC: 3000,
  NONE: 0,
});

const nf = typeof String.prototype.normalize === 'function' ? 'NFC' : undefined;

function normalize(value) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (nf) text = text.normalize(nf);
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

function toArray(value) {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined || value === '') return [];
  return [value];
}

function asSet(value) {
  if (value instanceof Set) return value;
  if (Array.isArray(value)) return new Set(value);
  return null;
}

/* --------------------------------------------------------------------------
   Engine
   -------------------------------------------------------------------------- */

/**
 * @param {Array<object>} indexEntries compact index rows
 * @param {{sort?: 'default'|'term'}} [options]
 */
export function createSearchEngine(indexEntries = [], options = {}) {
  const entries = Array.isArray(indexEntries) ? indexEntries : [];
  const n = entries.length;

  /* --- Pre-built normalised columns ------------------------------------ */
  const termLower = new Array(n);
  const expLower = new Array(n);
  const koLower = new Array(n);
  const ataLower = new Array(n);
  const typeLower = new Array(n);
  const tierLower = new Array(n);
  const topicLower = new Array(n);
  const subjectsLower = new Array(n); // lowercased subject list
  const subjectRaw = new Array(n);
  const wordStart = new Array(n); // precomputed "word starts with" flags helper

  const buildStarted =
    typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();

  for (let i = 0; i < n; i++) {
    const e = entries[i] || {};
    const term = normalize(e.t);
    termLower[i] = term;
    expLower[i] = normalize(e.x);
    koLower[i] = normalize(e.k);
    ataLower[i] = normalize(e.a);
    typeLower[i] = normalize(e.y);
    tierLower[i] = normalize(e.r);
    topicLower[i] = normalize(e.p);

    const subs = toArray(e.s).map((s) => String(s));
    subjectRaw[i] = subs;
    subjectsLower[i] = subs.map((s) => s.toLowerCase());
    wordStart[i] = term.replace(/[^a-z0-9]+/g, ' ').trim();
  }

  /* --- First-letter prefix index (avoids scanning everything) ---------- */
  const byFirstChar = new Map();
  for (let i = 0; i < n; i++) {
    const ch = termLower[i].charAt(0);
    if (!ch) continue;
    const bucket = byFirstChar.get(ch);
    if (bucket) bucket.push(i);
    else byFirstChar.set(ch, [i]);
  }

  /* --- Default display order (alphabetical by term) -------------------- */
  const defaultOrder = new Array(n);
  for (let i = 0; i < n; i++) defaultOrder[i] = i;
  if (options.sort !== 'index') {
    defaultOrder.sort((a, b) => {
      const cmp = termLower[a].localeCompare(termLower[b], 'en');
      if (cmp !== 0) return cmp;
      return String(entries[a]?.i || '').localeCompare(String(entries[b]?.i || ''));
    });
  }

  const idIndex = new Map();
  for (let i = 0; i < n; i++) {
    const id = entries[i]?.i;
    if (id !== undefined && id !== null) idIndex.set(String(id), i);
  }

  const buildMs =
    (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) -
    buildStarted;

  const queryCache = new Map();
  const QUERY_CACHE_LIMIT = 40;

  /* --- Filtering -------------------------------------------------------- */

  function passesFilters(i, filters, context) {
    if (filters.subject !== 'ALL') {
      const subs = subjectsLower[i];
      if (!subs.includes(filters.subject.toLowerCase())) return false;
    }
    if (filters.ataChapter !== 'ALL' && ataLower[i] !== filters.ataChapter.toLowerCase()) {
      return false;
    }
    if (filters.type !== 'ALL' && typeLower[i] !== filters.type.toLowerCase()) return false;
    if (filters.tier !== 'ALL' && tierLower[i] !== filters.tier.toLowerCase()) return false;

    const status = filters.studyStatus;
    if (status && status !== 'ALL') {
      const id = String(entries[i]?.i ?? '');
      const srsMap = context.srsMap;
      const record = srsMap ? (srsMap instanceof Map ? srsMap.get(id) : srsMap[id]) : null;
      if (status === 'bookmarked') {
        const set = asSet(context.bookmarkIds);
        if (!set || !set.has(id)) return false;
      } else if (status === 'wrong') {
        const set = asSet(context.wrongIds);
        if (!set || !set.has(id)) return false;
      } else if (status === 'new') {
        if (record && record.state && record.state !== 'new') return false;
      } else if (status === 'learning') {
        if (!record || (record.state !== 'learning' && record.state !== 'relearning')) {
          return false;
        }
      } else if (status === 'review') {
        if (!record || record.state !== 'review') return false;
      }
    }
    return true;
  }

  /** Score a single entry against a normalised query (0 = no match). */
  function scoreIndex(i, q) {
    const term = termLower[i];

    if (term === q) return RANK.EXACT_TERM;
    const exp = expLower[i];
    if (exp && exp === q) return RANK.EXACT_EXPANSION;
    const ko = koLower[i];
    if (ko && ko === q) return RANK.EXACT_KO;

    if (term.startsWith(q)) return RANK.PREFIX_TERM - Math.min(term.length, 900);
    if (wordStart[i].startsWith(q)) return RANK.PREFIX_WORD - Math.min(term.length, 900);
    if (exp && exp.startsWith(q)) return RANK.PREFIX_EXPANSION - Math.min(exp.length, 900);
    if (ko && ko.startsWith(q)) return RANK.PREFIX_KO - Math.min(ko.length, 900);

    if (ataLower[i] === q || ataLower[i].startsWith(q)) return RANK.ATA;
    if (typeLower[i] === q) return RANK.TYPE;

    const subTerm = term.indexOf(q);
    if (subTerm >= 0) return RANK.SUB_TERM - Math.min(subTerm, 900);
    const subKo = ko ? ko.indexOf(q) : -1;
    if (subKo >= 0) return RANK.SUB_KO - Math.min(subKo, 900);
    const subExp = exp ? exp.indexOf(q) : -1;
    if (subExp >= 0) return RANK.SUB_EXPANSION - Math.min(subExp, 900);
    if (topicLower[i].indexOf(q) >= 0) return RANK.SUB_TOPIC;

    return RANK.NONE;
  }

  /* --- Facets ------------------------------------------------------------ */

  function computeFacets(candidates, fields) {
    const out = {};
    for (const field of fields) {
      const counts = Object.create(null);
      for (let k = 0; k < candidates.length; k++) {
        const e = entries[candidates[k]] || {};
        if (field === 'subject') {
          const raw = e.s;
          if (Array.isArray(raw)) {
            for (let j = 0; j < raw.length; j++) {
              const s = raw[j];
              counts[s] = (counts[s] || 0) + 1;
            }
          } else if (raw) {
            counts[raw] = (counts[raw] || 0) + 1;
          } else {
            counts['(미지정)'] = (counts['(미지정)'] || 0) + 1;
          }
        } else if (field === 'ata') {
          const key = e.a || '(미지정)';
          counts[key] = (counts[key] || 0) + 1;
        } else if (field === 'type') {
          const key = e.y || '(미지정)';
          counts[key] = (counts[key] || 0) + 1;
        } else if (field === 'tier') {
          const key = e.r || '(미지정)';
          counts[key] = (counts[key] || 0) + 1;
        }
      }
      out[field] = counts;
    }
    return out;
  }

  /* --- Public search ------------------------------------------------------ */

  /**
   * @param {object} [options]
   * @param {string} [options.query]
   * @param {'ALL'|string} [options.subject]
   * @param {'ALL'|string} [options.ataChapter]
   * @param {'ALL'|string} [options.type]
   * @param {'ALL'|string} [options.tier]
   * @param {'ALL'|string} [options.studyStatus]
   * @param {Set<string>|string[]} [options.bookmarkIds]
   * @param {Set<string>|string[]} [options.wrongIds]
   * @param {Map<string,object>} [options.srsMap]
   * @param {number} [options.offset=0]
   * @param {number} [options.limit=50]
   * @param {boolean} [options.withFacets=true]
   * @param {'rank'|'term'|'ata'|'index'} [options.sort='rank']
   * @returns {{items:Array, total:number, offset:number, limit:number,
   *            page:number, pageCount:number, facets:object, tookMs:number, scanned:number}}
   */
  function search(options = {}) {
    const started =
      typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();

    const q = normalize(options.query ?? '');
    const filters = {
      subject: options.subject || 'ALL',
      ataChapter: options.ataChapter || 'ALL',
      type: options.type || 'ALL',
      tier: options.tier || 'ALL',
      studyStatus: options.studyStatus || 'ALL',
    };
    const context = {
      srsMap: options.srsMap || null,
      bookmarkIds: asSet(options.bookmarkIds),
      wrongIds: asSet(options.wrongIds),
    };
    const limit = Math.max(1, Number(options.limit ?? 50) || 50);
    const offset = Math.max(0, Number(options.offset ?? 0) || 0);
    const sort = options.sort || (q ? 'rank' : 'term');
    const withFacets = options.withFacets !== false;

    const cacheKey = JSON.stringify({ q, filters, sort, offset, limit });
    const cacheable =
      !context.srsMap &&
      filters.studyStatus !== 'bookmarked' &&
      filters.studyStatus !== 'wrong';
    const cached = cacheable ? queryCache.get(cacheKey) : null;
    if (cached) return { ...cached, cached: true };

    /* Collect candidates ------------------------------------------------ */
    const candidates = [];
    const scored = [];
    let scanned = 0;

    if (!q) {
      for (let k = 0; k < n; k++) {
        const i = defaultOrder[k];
        scanned++;
        if (passesFilters(i, filters, context)) candidates.push(i);
      }
    } else {
      // Single-letter queries only need the matching first-letter bucket.
      const useBucket = q.length === 1 && !/[0-9]/.test(q);

      if (useBucket) {
        const bucket = byFirstChar.get(q) || [];
        for (const i of bucket) {
          scanned++;
          if (!passesFilters(i, filters, context)) continue;
          const score = scoreIndex(i, q);
          if (score > 0) scored.push({ i, score });
        }
      } else {
        for (let i = 0; i < n; i++) {
          scanned++;
          if (!passesFilters(i, filters, context)) continue;
          const score = scoreIndex(i, q);
          if (score > 0) scored.push({ i, score });
        }
      }
    }

    /* Order -------------------------------------------------------------- */
    let ordered;
    if (q && sort === 'rank') {
      scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const lenCmp = termLower[a.i].length - termLower[b.i].length;
        if (lenCmp !== 0) return lenCmp;
        const termCmp = termLower[a.i] < termLower[b.i] ? -1 : termLower[a.i] > termLower[b.i] ? 1 : 0;
        if (termCmp !== 0) return termCmp;
        return String(entries[a.i]?.i || '').localeCompare(String(entries[b.i]?.i || ''));
      });
      ordered = scored.map((s) => s.i);
    } else if (sort === 'ata') {
      ordered = (q ? scored.map((s) => s.i) : candidates).slice().sort((a, b) => {
        const cmp = ataLower[a].localeCompare(ataLower[b]);
        if (cmp !== 0) return cmp;
        return termLower[a].localeCompare(termLower[b], 'en');
      });
    } else if (sort === 'index') {
      ordered = q ? scored.map((s) => s.i) : candidates;
    } else {
      ordered = (q ? scored.map((s) => s.i) : candidates).slice().sort((a, b) => {
        const cmp = termLower[a].localeCompare(termLower[b], 'en');
        if (cmp !== 0) return cmp;
        return String(entries[a]?.i || '').localeCompare(String(entries[b]?.i || ''));
      });
    }

    const scoreByIndex = new Map();
    if (q && sort === 'rank') {
      for (const s of scored) scoreByIndex.set(s.i, s.score);
    }

    /* Paginate ------------------------------------------------------------ */
    const total = ordered.length;
    const page = Math.floor(offset / limit) + 1;
    const pageCount = Math.max(1, Math.ceil(total / limit));
    const slice = ordered.slice(offset, offset + limit);

    const items = slice.map((idx, k) => ({
      entry: entries[idx],
      score: scoreByIndex.has(idx) ? scoreByIndex.get(idx) : 0,
      position: offset + k,
    }));

    const facets = withFacets
      ? computeFacets(ordered, ['subject', 'ata', 'type', 'tier'])
      : {};

    const tookMs =
      (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) -
      started;

    const result = {
      query: options.query ?? '',
      normalizedQuery: q,
      items,
      total,
      offset,
      limit,
      page,
      pageCount,
      facets,
      tookMs: Math.round(tookMs * 100) / 100,
      scanned,
      cached: false,
    };

    if (cacheable) {
      if (queryCache.size >= QUERY_CACHE_LIMIT) {
        const oldest = queryCache.keys().next().value;
        queryCache.delete(oldest);
      }
      queryCache.set(cacheKey, result);
    }

    return result;
  }

  /** Facet counts only (no pagination work). */
  function facets(options = {}, fields = ['subject', 'ata', 'type', 'tier']) {
    const q = normalize(options.query ?? '');
    const filters = {
      subject: options.subject || 'ALL',
      ataChapter: options.ataChapter || 'ALL',
      type: options.type || 'ALL',
      tier: options.tier || 'ALL',
      studyStatus: options.studyStatus || 'ALL',
    };
    const context = {
      srsMap: options.srsMap || null,
      bookmarkIds: asSet(options.bookmarkIds),
      wrongIds: asSet(options.wrongIds),
    };
    const candidates = [];
    for (let i = 0; i < n; i++) {
      if (!passesFilters(i, filters, context)) continue;
      if (q && scoreIndex(i, q) === 0) continue;
      candidates.push(i);
    }
    return computeFacets(candidates, fields);
  }

  function getEntry(id) {
    const i = idIndex.get(String(id));
    return i === undefined ? null : entries[i];
  }

  function getEntriesByIds(ids) {
    const out = [];
    for (const id of ids || []) {
      const i = idIndex.get(String(id));
      if (i !== undefined) out.push(entries[i]);
    }
    return out;
  }

  function clearCache() {
    queryCache.clear();
  }

  return {
    size: n,
    entries,
    buildMs: Math.round(buildMs * 100) / 100,
    search,
    facets,
    getEntry,
    getEntriesByIds,
    clearCache,
    /** Exposed for tests: score a raw entry index against a query. */
    _scoreIndex: scoreIndex,
    _normalize: normalize,
  };
}

/** One-shot helper for simple use cases. */
export function searchIndex(indexEntries, query, options = {}) {
  return createSearchEngine(indexEntries).search({ query, ...options });
}