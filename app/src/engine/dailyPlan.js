/* ==========================================================================
   A&P Vocab — Daily Study Plan Engine (pure, deterministic)
   ---------------------------------------------------------------------------
   Day-by-Day plan generation on top of the shared vocabulary index:

   · shuffle mode  — deterministic seeded (mulberry32 over
                     `YYYY-MM-DD#day-N`) random selection of unassigned words;
                     the order is fixed once a day is created, so Day 1 stays
                     replayable and Day 2 never repeats Day 1 words.
   · section mode  — ordered selection (ATA chapter → tier → term) from a
                     chosen subject / ATA chapter. When the chosen chapter has
                     fewer remaining words than the daily limit, the day is
                     finished cleanly with just those words
                     (`shortChapterDone: true`) — nothing is pulled from other
                     chapters.

   Also owns: past-day accessibility (strict future-day lock), study-day
   record normalisation and the "resolve or create today's plan" decision
   helper used by the Flashcards / SRS / Dashboard views.

   Every function here is pure — no IndexedDB, no DOM, no clock reads except
   the `now` values handed in by the caller.
   ========================================================================== */

import { mulberry32, shuffle } from './quiz.js';

export const PLAN_MODES = Object.freeze({
  SHUFFLE: 'shuffle',
  SECTION: 'section',
});

export const DEFAULT_PLAN_MODE = PLAN_MODES.SHUFFLE;

/** Tier ordering used by section mode (core first, then standard, advanced). */
const TIER_PRIORITY = Object.freeze({ core: 0, standard: 1, advanced: 2 });

/* --------------------------------------------------------------------------
   Small helpers
   -------------------------------------------------------------------------- */

function toMs(now) {
  if (typeof now === 'number') return now;
  if (now instanceof Date) return now.getTime();
  if (typeof now === 'string') {
    const parsed = Date.parse(now);
    return Number.isNaN(parsed) ? Date.now() : parsed;
  }
  return Date.now();
}

/** xmur3-style string hash so `${date}#day-${n}` seeds become a uint32. */
export function hashSeed(text) {
  const str = String(text);
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

function entriesOf(indexEntries) {
  return (Array.isArray(indexEntries) ? indexEntries : []).filter(
    (entry) => entry && entry.i
  );
}

function mapOf(srsMap) {
  if (srsMap instanceof Map) return srsMap;
  if (srsMap && typeof srsMap === 'object') return new Map(Object.entries(srsMap));
  return new Map();
}

/* --------------------------------------------------------------------------
   Assigned-word bookkeeping
   -------------------------------------------------------------------------- */

/**
 * Collects every word id already assigned to a study day so future decks
 * never repeat them.
 *
 * @param {Array<object>} existingDays study-day records
 * @param {{excludeDayNumber?: number|null}} [options] skip one day (e.g. when
 *   regenerating today's own deck so it does not exclude its own words)
 * @returns {Set<string>}
 */
export function collectAssignedIds(existingDays, options = {}) {
  const excludeDayNumber =
    options.excludeDayNumber === undefined ? null : options.excludeDayNumber;
  const ids = new Set();
  for (const day of Array.isArray(existingDays) ? existingDays : []) {
    if (!day) continue;
    if (excludeDayNumber != null && Number(day.dayNumber) === Number(excludeDayNumber)) {
      continue;
    }
    for (const id of Array.isArray(day.flashcardWordIds) ? day.flashcardWordIds : []) {
      if (id !== null && id !== undefined && id !== '') ids.add(String(id));
    }
  }
  return ids;
}

/* --------------------------------------------------------------------------
   Deck generation
   -------------------------------------------------------------------------- */

/**
 * Builds one day's flashcard word list.
 *
 * @param {Array<object>} indexEntries compact `index.json` entries
 * @param {Array<object>} existingDays other study days (for overlap exclusion)
 * @param {Map<string,object>|object} srsMap wordId -> SRS record
 * @param {object} [options]
 * @param {string} [options.date=''] YYYY-MM-DD the day is planned for
 * @param {number} [options.dayNumber=1]
 * @param {'shuffle'|'section'} [options.mode='shuffle']
 * @param {string} [options.subject='ALL']
 * @param {string} [options.ataChapter='ALL']
 * @param {number} [options.limit=20] daily new-word goal
 * @param {number|null} [options.excludeDayNumber] day to skip when collecting
 *   assigned ids (regenerating that same day)
 * @param {boolean} [options.includeStudiedInExclusion=false] when true,
 *   already-studied words are NOT excluded from the pool
 * @returns {{wordIds: string[], totalEligible: number, shortChapterDone: boolean,
 *   exhausted: boolean, mode: string, subject: string, ataChapter: string,
 *   targetCount: number}}
 */
export function generateDailyDeck(indexEntries, existingDays, srsMap, options = {}) {
  const entries = entriesOf(indexEntries);
  const limit = Math.max(1, Number(options.limit) || 20);
  const mode =
    options.mode === PLAN_MODES.SECTION ? PLAN_MODES.SECTION : PLAN_MODES.SHUFFLE;
  const date = typeof options.date === 'string' ? options.date : '';
  const dayNumber = Math.max(1, Math.trunc(Number(options.dayNumber)) || 1);

  /* Explicit section filters ('ALL'/empty means "no filter"). */
  const subject =
    options.subject && options.subject !== 'ALL' ? String(options.subject) : null;
  const ataChapter =
    options.ataChapter && options.ataChapter !== 'ALL' ? String(options.ataChapter) : null;

  const assigned = collectAssignedIds(existingDays, {
    excludeDayNumber: options.excludeDayNumber ?? null,
  });
  const map = mapOf(srsMap);

  /* 1. Never repeat a word already assigned to another day. */
  let pool = entries.filter((entry) => !assigned.has(String(entry.i)));

  /* 2. Prefer never-studied words, unless that would empty the pool. */
  if (options.includeStudiedInExclusion !== true) {
    const fresh = pool.filter((entry) => {
      const record = map.get(entry.i);
      return !record || record.state === 'new';
    });
    if (fresh.length > 0) pool = fresh;
  }

  /* 3. Section filters — applied whenever they are explicitly chosen
        (normally 'ALL' in shuffle mode, i.e. the whole index). */
  let filtered = pool;
  if (subject) {
    filtered = filtered.filter((entry) =>
      (Array.isArray(entry.s) ? entry.s : []).includes(subject)
    );
  }
  if (ataChapter) {
    filtered = filtered.filter((entry) => (entry.a || '') === ataChapter);
  }

  if (mode === PLAN_MODES.SECTION) {
    /* Ordered: ATA chapter ↑ → tier (core → standard → advanced) → term ↑. */
    const sorted = filtered.slice().sort((a, b) => {
      const ataCmp = String(a.a || '').localeCompare(String(b.a || ''));
      if (ataCmp !== 0) return ataCmp;
      const tierA = TIER_PRIORITY[a.r] !== undefined ? TIER_PRIORITY[a.r] : 1;
      const tierB = TIER_PRIORITY[b.r] !== undefined ? TIER_PRIORITY[b.r] : 1;
      if (tierA !== tierB) return tierA - tierB;
      return String(a.t || '').localeCompare(String(b.t || ''));
    });
    const wordIds = sorted.slice(0, limit).map((entry) => String(entry.i));
    return {
      wordIds,
      totalEligible: filtered.length,
      /* The chosen chapter/subject ran out before the daily limit — finish
         today cleanly with exactly these remaining words. */
      shortChapterDone:
        Boolean(subject || ataChapter) &&
        filtered.length > 0 &&
        filtered.length < limit,
      exhausted: filtered.length === 0,
      mode,
      subject: subject || 'ALL',
      ataChapter: ataChapter || 'ALL',
      targetCount: limit,
    };
  }

  /* Shuffle: deterministic seeded Fisher–Yates over the eligible pool.
     Same date + dayNumber always yields the same order (replayable day);
     a different day gets a genuinely random, non-alphabetical order. */
  const rng = mulberry32(hashSeed(`${date}#day-${dayNumber}`));
  const mixed = shuffle(filtered, rng);
  const wordIds = mixed.slice(0, limit).map((entry) => String(entry.i));
  return {
    wordIds,
    totalEligible: filtered.length,
    shortChapterDone: false,
    exhausted: filtered.length === 0,
    mode,
    subject: subject || 'ALL',
    ataChapter: ataChapter || 'ALL',
    targetCount: limit,
  };
}

/* --------------------------------------------------------------------------
   Day accessibility & future lock
   -------------------------------------------------------------------------- */

/**
 * Days the user may open right now: everything dated on or before today,
 * ascending by day number. Future days are strictly excluded.
 *
 * @param {Array<object>} allDays every study-day record
 * @param {string} todayDate YYYY-MM-DD
 * @returns {Array<object>}
 */
export function getAccessibleDays(allDays, todayDate) {
  return (Array.isArray(allDays) ? allDays : [])
    .filter((day) => day && typeof day.date === 'string' && day.date <= todayDate)
    .slice()
    .sort((a, b) => (Number(a.dayNumber) || 0) - (Number(b.dayNumber) || 0));
}

/**
 * True when `dayNumber`/`date` lies in the future relative to today — the
 * caller must lock (disable) such days everywhere.
 *
 * @returns {boolean}
 */
export function isFutureDay(dayNumber, todayDayNumber, date, todayDate) {
  if (todayDayNumber != null && Number(dayNumber) > Number(todayDayNumber)) return true;
  if (date && todayDate && date > todayDate) return true;
  return false;
}

/* --------------------------------------------------------------------------
   Study-day records
   -------------------------------------------------------------------------- */

/**
 * Normalised study-day record (the shape persisted in `studyDays`).
 * @param {{dayNumber:number, date:string, deck:object, now?:number|string|Date}} input
 */
export function createStudyDayRecord({ dayNumber, date, deck, now = Date.now() } = {}) {
  const source = deck && typeof deck === 'object' ? deck : {};
  const timestamp = new Date(toMs(now)).toISOString();
  return {
    dayNumber: Math.max(1, Math.trunc(Number(dayNumber)) || 1),
    date: typeof date === 'string' ? date : '',
    mode: source.mode === PLAN_MODES.SECTION ? PLAN_MODES.SECTION : PLAN_MODES.SHUFFLE,
    subject: typeof source.subject === 'string' && source.subject ? source.subject : 'ALL',
    ataChapter:
      typeof source.ataChapter === 'string' && source.ataChapter ? source.ataChapter : 'ALL',
    targetCount: Math.max(1, Math.trunc(Number(source.targetCount)) || 20),
    flashcardWordIds: Array.isArray(source.wordIds) ? source.wordIds.map(String) : [],
    totalEligible: Math.max(0, Math.trunc(Number(source.totalEligible)) || 0),
    shortChapterDone: Boolean(source.shortChapterDone),
    exhausted: Boolean(source.exhausted),
    cursor: 0,
    viewedWordIds: [],
    reviewedWordIds: [],
    completed: false,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

/**
 * Pure decision helper: find (or create) today's study plan.
 *
 * · An existing, untouched today-plan whose mode/subject/ATA/limit no longer
 *   match the settings is marked `needsAutoRefresh` with a freshly generated
 *   deck for the SAME day number.
 * · An existing started today-plan is returned untouched.
 * · No today-plan yet → a brand-new day (`max accessible day + 1`) is created.
 * · A day for any date AFTER `todayDate` is never created.
 *
 * @param {Array<object>} allDays every study-day record
 * @param {Array<object>} indexEntries compact index entries
 * @param {Map<string,object>|object} srsMap wordId -> SRS record
 * @param {object} settings app settings (dailyNewLimit, flashcardPlanMode,
 *   flashcardPlanSubject, flashcardPlanAta)
 * @param {string} todayDate YYYY-MM-DD
 * @returns {{day: object, isNew: boolean, needsAutoRefresh: boolean}}
 */
export function resolveOrCreateTodayPlan(allDays, indexEntries, srsMap, settings = {}, todayDate) {
  const date = typeof todayDate === 'string' ? todayDate : '';
  const accessible = getAccessibleDays(allDays, date);

  const mode =
    settings.flashcardPlanMode === PLAN_MODES.SECTION
      ? PLAN_MODES.SECTION
      : PLAN_MODES.SHUFFLE;
  const subject =
    typeof settings.flashcardPlanSubject === 'string' && settings.flashcardPlanSubject
      ? settings.flashcardPlanSubject
      : 'ALL';
  const ataChapter =
    typeof settings.flashcardPlanAta === 'string' && settings.flashcardPlanAta
      ? settings.flashcardPlanAta
      : 'ALL';
  const limit = Math.max(1, Number(settings.dailyNewLimit) || 20);

  const existing = accessible.find((day) => day && day.date === date);
  if (existing) {
    const started = Array.isArray(existing.viewedWordIds) && existing.viewedWordIds.length > 0;
    const samePlan =
      (existing.mode || PLAN_MODES.SHUFFLE) === mode &&
      (existing.subject || 'ALL') === subject &&
      (existing.ataChapter || 'ALL') === ataChapter &&
      (Math.trunc(Number(existing.targetCount)) || 20) === limit;

    if (!started && !samePlan) {
      /* Settings changed before the learner started — quietly rebuild the
         same day with the new configuration. */
      const deck = generateDailyDeck(indexEntries, accessible, srsMap, {
        date,
        dayNumber: existing.dayNumber,
        mode,
        subject,
        ataChapter,
        limit,
        excludeDayNumber: existing.dayNumber,
      });
      const fresh = createStudyDayRecord({
        dayNumber: existing.dayNumber,
        date,
        deck,
        now: Date.now(),
      });
      return { day: fresh, isNew: true, needsAutoRefresh: true };
    }
    return { day: existing, isNew: false, needsAutoRefresh: false };
  }

  /* Brand-new day for today: the next number after the latest accessible day. */
  let maxDayNumber = 0;
  for (const day of accessible) {
    maxDayNumber = Math.max(maxDayNumber, Math.trunc(Number(day.dayNumber)) || 0);
  }
  const dayNumber = maxDayNumber + 1;
  const deck = generateDailyDeck(indexEntries, accessible, srsMap, {
    date,
    dayNumber,
    mode,
    subject,
    ataChapter,
    limit,
  });
  const day = createStudyDayRecord({ dayNumber, date, deck, now: Date.now() });
  return { day, isNew: true, needsAutoRefresh: false };
}

/* --------------------------------------------------------------------------
   Studied-pool SRS review builder (strict: studied words ONLY)
   -------------------------------------------------------------------------- */

/**
 * Builds today's SRS review pool strictly from words the learner has
 * ALREADY studied — never from unstudied dictionary entries.
 *
 * A word counts as "studied" when it appears in:
 *  · `day.viewedWordIds`  of any accessible day (seen in flashcards), or
 *  · `day.reviewedWordIds` of any accessible day (rated in SRS), or
 *  · `srsMap` with a non-`new` record (rated via flashcards or an earlier
 *    SRS session).
 *
 * Caps:
 *  · Day 1 (single accessible day, dayNumber ≤ 1):
 *      maxAllowed = min(totalStudied, dailyNewLimit, dailyReviewLimit)
 *    — the review can never exceed the daily flashcard limit, so a Day 1
 *      learner with 10 flashcards configured reviews at most 10 words.
 *  · Day 2+: maxAllowed = min(totalStudied, dailyReviewLimit), plus an
 *    interactive `countOptions` list so the learner can pick a smaller
 *    slice of the cumulative studied pool (`selectedCount`).
 *
 * Ordering (SM-2 priority, studied words only):
 *  1. `due`      — rated cards whose dueDate has arrived (most overdue first)
 *  2. `unrated`  — studied in flashcards but not yet SRS-rated
 *                  (most recent day first, then deck order)
 *  3. `practice` — already rated and not yet due (earliest due first, then
 *                  lower ease factor = harder cards first)
 *
 * @param {Array<object>} accessibleDays study-day records dated ≤ today
 *   (ascending or not — sorted internally)
 * @param {Array<object>} indexEntries compact `index.json` entries
 * @param {Map<string,object>|object} srsMap wordId -> SRS record
 * @param {object} [options]
 * @param {number} [options.todayDayNumber] default: max accessible dayNumber (or 1)
 * @param {number} [options.dailyNewLimit=20] Settings "하루 새 단어"
 * @param {number} [options.dailyReviewLimit=200] Settings "하루 복습 카드"
 * @param {number|null} [options.selectedCount=null] Day 2+ count picker choice
 * @param {string} [options.subject='ALL']
 * @param {string} [options.ataChapter='ALL']
 * @param {number|string|Date} [options.now=Date.now()]
 * @returns {{items: Array<{entry:object, card:object|null, bucket:string}>,
 *   allStudiedIds: string[], totalStudied: number, dueTotal: number,
 *   unratedTotal: number, practiceTotal: number, maxAllowed: number,
 *   activeCount: number, countOptions: number[], isDayOne: boolean}}
 */
export function buildDailySrsReviewPool(accessibleDays, indexEntries, srsMap, options = {}) {
  const days = (Array.isArray(accessibleDays) ? accessibleDays : [])
    .filter((day) => day && typeof day === 'object')
    .slice()
    .sort((a, b) => (Number(a.dayNumber) || 0) - (Number(b.dayNumber) || 0));
  const map = mapOf(srsMap);
  const nowMs = toMs(options.now ?? Date.now());

  /* Default today's day number = the latest accessible day (≥ 1). */
  let maxDayNumber = 1;
  for (const day of days) {
    maxDayNumber = Math.max(maxDayNumber, Math.trunc(Number(day.dayNumber)) || 0);
  }
  const todayDayNumber = Math.max(
    1,
    Math.trunc(Number(options.todayDayNumber ?? maxDayNumber)) || 1
  );

  const newCap = Math.max(0, Math.trunc(Number(options.dailyNewLimit ?? 20)) || 0);
  const reviewCap = Math.max(0, Math.trunc(Number(options.dailyReviewLimit ?? 200)) || 0);

  const subject =
    options.subject && options.subject !== 'ALL' ? String(options.subject) : null;
  const ataChapter =
    options.ataChapter && options.ataChapter !== 'ALL' ? String(options.ataChapter) : null;

  /* --- Step A — strictly studied word ids --------------------------------- */

  const entryMap = new Map();
  for (const entry of entriesOf(indexEntries)) entryMap.set(String(entry.i), entry);

  /** wordId -> { dayNumber, deckPos } of the most recent day it was seen on. */
  const lastSeen = new Map();
  for (const day of days) {
    const dayNumber = Math.trunc(Number(day.dayNumber)) || 1;
    const deckIds = (Array.isArray(day.flashcardWordIds) ? day.flashcardWordIds : []).map(String);
    const viewedIds = Array.isArray(day.viewedWordIds) ? day.viewedWordIds.map(String) : [];
    const reviewedIds = Array.isArray(day.reviewedWordIds)
      ? day.reviewedWordIds.map(String)
      : [];
    const deckPosOf = (id) => {
      const deckIdx = deckIds.indexOf(id);
      if (deckIdx >= 0) return deckIdx;
      const viewedIdx = viewedIds.indexOf(id);
      if (viewedIdx >= 0) return viewedIdx;
      return Number.MAX_SAFE_INTEGER;
    };
    for (const id of [...viewedIds, ...reviewedIds]) {
      if (!id) continue;
      const prev = lastSeen.get(id);
      if (!prev || dayNumber >= prev.dayNumber) {
        lastSeen.set(id, { dayNumber, deckPos: deckPosOf(id) });
      }
    }
  }

  /* Words already rated (subject flashcards or an earlier SRS session). */
  for (const [wordId, record] of map) {
    if (!record || !record.state || record.state === 'new') continue;
    const id = wordId === null || wordId === undefined ? '' : String(wordId);
    if (!id) continue;
    if (!lastSeen.has(id)) {
      lastSeen.set(id, { dayNumber: 0, deckPos: Number.MAX_SAFE_INTEGER });
    }
  }

  /* Resolve against the index (unknown ids are ignored) + scope filters. */
  const studiedEntries = [];
  for (const id of lastSeen.keys()) {
    const entry = entryMap.get(id);
    if (!entry) continue;
    if (subject && !(Array.isArray(entry.s) ? entry.s : []).includes(subject)) continue;
    if (ataChapter && (entry.a || '') !== ataChapter) continue;
    studiedEntries.push(entry);
  }

  /* Every studied word id in the CURRENT scope — BEFORE the activeCount
     slice. SRS session resume validation checks a saved session against
     this full set (not the freshly sorted top-N slice), so rating a card
     ("쉬움" → dueDate +4d) can never wipe an in-progress session even
     when totalStudied > activeCount. */
  const allStudiedIds = studiedEntries.map((entry) => String(entry.i));

  /* --- Step B — caps & dynamic count options ------------------------------- */

  const totalStudied = studiedEntries.length;
  const isDayOne = days.length <= 1 && todayDayNumber <= 1;

  const maxAllowed = isDayOne
    ? Math.min(totalStudied, newCap, reviewCap)
    : Math.min(totalStudied, reviewCap);

  let countOptions;
  if (!isDayOne && totalStudied > 0) {
    const set = new Set();
    for (const value of [10, 20, 30, 50, 100]) {
      if (value < totalStudied) set.add(value);
    }
    set.add(totalStudied);
    if (reviewCap > 0 && reviewCap < totalStudied) set.add(reviewCap);
    countOptions = [...set].sort((a, b) => a - b);
  } else {
    countOptions = maxAllowed > 0 ? [maxAllowed] : [];
  }

  let activeCount;
  if (!isDayOne && options.selectedCount != null && Number(options.selectedCount) > 0) {
    activeCount = Math.min(Math.trunc(Number(options.selectedCount)), totalStudied);
  } else {
    activeCount = maxAllowed;
  }

  /* --- Step C — SM-2 priority ordering (studied entries only) -------------- */

  const tierDue = [];
  const tierUnrated = [];
  const tierPractice = [];

  for (const entry of studiedEntries) {
    const rec = map.get(entry.i) || null;
    const seen = lastSeen.get(String(entry.i)) || { dayNumber: 0, deckPos: 0 };
    const dueMs = rec && rec.dueDate ? Date.parse(rec.dueDate) : NaN;

    if (rec && rec.state !== 'new') {
      if (rec.dueDate && !Number.isNaN(dueMs) && dueMs <= nowMs) {
        tierDue.push({ entry, card: rec, bucket: 'due', dueMs });
      } else {
        tierPractice.push({ entry, card: rec, bucket: 'practice', dueMs });
      }
    } else {
      tierUnrated.push({ entry, card: rec || null, bucket: 'unrated', seen });
    }
  }

  /* Tier 1: most overdue first. */
  tierDue.sort((a, b) => a.dueMs - b.dueMs);
  /* Tier 2: most recently studied day first, then deck order. */
  tierUnrated.sort((a, b) => {
    if (b.seen.dayNumber !== a.seen.dayNumber) return b.seen.dayNumber - a.seen.dayNumber;
    return a.seen.deckPos - b.seen.deckPos;
  });
  /* Tier 3: earliest due first, then harder (lower ease) cards first. */
  tierPractice.sort((a, b) => {
    const dueA = Number.isNaN(a.dueMs) ? Number.POSITIVE_INFINITY : a.dueMs;
    const dueB = Number.isNaN(b.dueMs) ? Number.POSITIVE_INFINITY : b.dueMs;
    if (dueA !== dueB) return dueA - dueB;
    const efA = Number.isFinite(+a.card.easeFactor) ? +a.card.easeFactor : 2.5;
    const efB = Number.isFinite(+b.card.easeFactor) ? +b.card.easeFactor : 2.5;
    return efA - efB;
  });

  const items = [...tierDue, ...tierUnrated, ...tierPractice]
    .slice(0, activeCount)
    .map((item) => ({ entry: item.entry, card: item.card, bucket: item.bucket }));

  return {
    items,
    allStudiedIds,
    totalStudied,
    dueTotal: tierDue.length,
    unratedTotal: tierUnrated.length,
    practiceTotal: tierPractice.length,
    maxAllowed,
    activeCount,
    countOptions,
    isDayOne,
  };
}

/* --------------------------------------------------------------------------
   Apply settings changes to today's plan immediately
   -------------------------------------------------------------------------- */

/**
 * Pure "apply the new settings right now" helper: adjusts (or rebuilds)
 * TODAY's study day so Home / Flashcards / SRS / the drawer summary reflect
 * a just-saved settings change immediately — even after the learner already
 * viewed cards today.
 *
 * · Same scope (mode / subject / ATA chapter unchanged), only the daily
 *   limit changed:
 *   – shrinking keeps already-viewed words first (in their existing deck
 *     order) plus unviewed words up to the new limit; `viewedWordIds` is
 *     intersected with the kept words and `cursor` is clamped safely.
 *   – growing keeps the ENTIRE existing deck untouched (100% progress and
 *     cursor preservation) and appends freshly generated words.
 * · Scope changed (mode / subject / ATA chapter): today's deck is rebuilt
 *   from scratch for the new configuration; today's cursor / viewed progress
 *   reset (the words simply move to the new deck).
 * · `dailyNewLimit === 0` empties today's plan cleanly
 *   (`targetCount: 0`, `completed: true`).
 *
 * Past days (Day 1..N-1) are only read for overlap exclusion — this function
 * never mutates them; it returns a brand-new record for `todayDay` alone.
 *
 * @param {object} todayDay the existing today study-day record
 * @param {Array<object>} allDays every study-day record (past days included)
 * @param {Array<object>} indexEntries compact `index.json` entries
 * @param {Map<string,object>|object} srsMap wordId -> SRS record
 * @param {object} settings app settings (dailyNewLimit, flashcardPlanMode,
 *   flashcardPlanSubject, flashcardPlanAta)
 * @param {number|string|Date} [now=Date.now()] timestamp for `updatedAt`
 * @returns {object} the updated study-day record (persist via
 *   `store.saveStudyDay`)
 */
export function applySettingsToTodayPlan(
  todayDay,
  allDays,
  indexEntries,
  srsMap,
  settings = {},
  now = Date.now()
) {
  const source = todayDay && typeof todayDay === 'object' ? todayDay : {};
  const days = Array.isArray(allDays) ? allDays : [];

  const mode =
    settings.flashcardPlanMode === PLAN_MODES.SECTION
      ? PLAN_MODES.SECTION
      : PLAN_MODES.SHUFFLE;
  const subject =
    typeof settings.flashcardPlanSubject === 'string' && settings.flashcardPlanSubject
      ? settings.flashcardPlanSubject
      : 'ALL';
  const ataChapter =
    typeof settings.flashcardPlanAta === 'string' && settings.flashcardPlanAta
      ? settings.flashcardPlanAta
      : 'ALL';

  /* An explicit 0 daily limit empties today's plan cleanly. */
  const rawLimit = Number(settings.dailyNewLimit);
  const zeroLimit = rawLimit === 0;
  const limit = Math.max(1, Math.trunc(rawLimit) || 20);

  const dayNumber = Math.max(1, Math.trunc(Number(source.dayNumber)) || 1);
  const date = typeof source.date === 'string' ? source.date : '';
  const createdAt =
    typeof source.createdAt === 'string' && source.createdAt
      ? source.createdAt
      : new Date(toMs(now)).toISOString();
  const reviewedWordIds = [
    ...new Set(
      (Array.isArray(source.reviewedWordIds) ? source.reviewedWordIds : [])
        .filter((id) => id !== null && id !== undefined && id !== '')
        .map(String)
    ),
  ];
  const viewedIds = [
    ...new Set(
      (Array.isArray(source.viewedWordIds) ? source.viewedWordIds : [])
        .filter((id) => id !== null && id !== undefined && id !== '')
        .map(String)
    ),
  ];
  const existingIds = (Array.isArray(source.flashcardWordIds) ? source.flashcardWordIds : []).map(
    String
  );
  const existingCursor = Math.max(0, Math.trunc(Number(source.cursor)) || 0);

  const timestamp = new Date(toMs(now)).toISOString();
  const base = { dayNumber, date, reviewedWordIds, createdAt, updatedAt: timestamp };

  if (zeroLimit) {
    return {
      ...base,
      mode,
      subject,
      ataChapter,
      targetCount: 0,
      flashcardWordIds: [],
      totalEligible: 0,
      shortChapterDone: false,
      exhausted: true,
      cursor: 0,
      viewedWordIds: [],
      completed: true,
    };
  }

  const existingMode =
    source.mode === PLAN_MODES.SECTION ? PLAN_MODES.SECTION : PLAN_MODES.SHUFFLE;
  const existingSubject =
    typeof source.subject === 'string' && source.subject ? source.subject : 'ALL';
  const existingAta =
    typeof source.ataChapter === 'string' && source.ataChapter ? source.ataChapter : 'ALL';
  const scopeChanged =
    existingMode !== mode || existingSubject !== subject || existingAta !== ataChapter;

  /* The short-chapter flag only applies to a narrowed section scope. */
  const shortChapterScope =
    mode === PLAN_MODES.SECTION && (ataChapter !== 'ALL' || subject !== 'ALL');

  /* --- Case 2: scope changed → rebuild today's deck freshly ---------------- */
  if (scopeChanged) {
    const accessible = getAccessibleDays(days, date);
    const deck = generateDailyDeck(indexEntries, accessible, srsMap, {
      date,
      dayNumber,
      mode,
      subject,
      ataChapter,
      limit,
      excludeDayNumber: dayNumber,
    });
    const flashcardWordIds = deck.wordIds;
    return {
      ...base,
      mode,
      subject,
      ataChapter,
      targetCount: limit,
      flashcardWordIds,
      totalEligible: deck.totalEligible,
      shortChapterDone: deck.shortChapterDone,
      exhausted: deck.exhausted,
      cursor: 0,
      viewedWordIds: [],
      completed: flashcardWordIds.length === 0,
    };
  }

  /* --- Case 1: same scope — only the daily limit may have changed ---------- */

  /* Unchanged deck: refresh the stamped target count only. */
  if (limit === existingIds.length) {
    return {
      ...base,
      mode,
      subject,
      ataChapter,
      targetCount: limit,
      flashcardWordIds: [...existingIds],
      totalEligible: Math.max(0, Math.trunc(Number(source.totalEligible)) || 0),
      shortChapterDone: Boolean(source.shortChapterDone),
      exhausted: Boolean(source.exhausted),
      cursor: existingCursor,
      viewedWordIds: [...viewedIds],
      completed: Boolean(source.completed),
    };
  }

  /* Shrinking: viewed words keep their deck-order positions first, then
     unviewed words fill the remaining slots up to the new limit. */
  if (limit < existingIds.length) {
    const viewedSet = new Set(viewedIds);
    const keptViewed = existingIds.filter((id) => viewedSet.has(id)).slice(0, limit);
    const keptUnviewed = existingIds
      .filter((id) => !viewedSet.has(id))
      .slice(0, limit - keptViewed.length);
    const flashcardWordIds = [...keptViewed, ...keptUnviewed];
    const keptSet = new Set(flashcardWordIds);
    const nextViewed = viewedIds.filter((id) => keptSet.has(id));
    return {
      ...base,
      mode,
      subject,
      ataChapter,
      targetCount: limit,
      flashcardWordIds,
      totalEligible: Math.max(0, Math.trunc(Number(source.totalEligible)) || 0),
      shortChapterDone:
        shortChapterScope && flashcardWordIds.length > 0 && flashcardWordIds.length < limit,
      exhausted: Boolean(source.exhausted),
      cursor:
        flashcardWordIds.length > 0
          ? Math.min(existingCursor, flashcardWordIds.length - 1)
          : 0,
      viewedWordIds: nextViewed,
      completed:
        flashcardWordIds.length > 0 ? nextViewed.length >= flashcardWordIds.length : true,
    };
  }

  /* Growing: keep the ENTIRE existing deck (viewed words + cursor survive
     100%) and append freshly generated words until the new limit. */
  const needed = limit - existingIds.length;
  const existingSet = new Set(existingIds);
  const candidates = generateDailyDeck(indexEntries, days, srsMap, {
    date,
    dayNumber,
    mode,
    subject,
    ataChapter,
    /* Over-generate: today's own words are excluded from the assigned-id
       set (excludeDayNumber), so some may leak back into the candidate
       list — the extra room keeps `needed` distinct additions available. */
    limit: needed + existingIds.length,
    excludeDayNumber: dayNumber,
  });
  const additions = candidates.wordIds
    .filter((id) => !existingSet.has(id))
    .slice(0, needed);
  const flashcardWordIds = [...existingIds, ...additions];
  return {
    ...base,
    mode,
    subject,
    ataChapter,
    targetCount: limit,
    flashcardWordIds,
    totalEligible: candidates.totalEligible,
    shortChapterDone:
      shortChapterScope && flashcardWordIds.length > 0 && flashcardWordIds.length < limit,
    exhausted: candidates.exhausted,
    cursor: Math.min(existingCursor, Math.max(0, flashcardWordIds.length - 1)),
    viewedWordIds: [...viewedIds],
    completed:
      flashcardWordIds.length > 0 && viewedIds.length >= flashcardWordIds.length,
  };
}