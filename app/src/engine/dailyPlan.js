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