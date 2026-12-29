/* ==========================================================================
   A&P Vocab — SM-2 Spaced Repetition Engine (pure, deterministic)
   ---------------------------------------------------------------------------
   Ratings
     1 Again / 다시   2 Hard / 어려움   3 Good / 알맞음   4 Easy / 쉬움

   Card shape (matches the `srs` object store in db/store.js)
     { wordId, easeFactor, interval, repetitions, dueDate,
       lastReviewedAt, lapses, state, graduationInterval? }

   `interval` is expressed in MINUTES while a card is in `learning` /
   `relearning`, and in DAYS once it reaches `review`. `graduationInterval`
   remembers the pre-lapse day interval so relearning can graduate back to a
   sensible value.
   ========================================================================== */

export const RATING = Object.freeze({
  AGAIN: 1,
  HARD: 2,
  GOOD: 3,
  EASY: 4,
});

export const RATING_ORDER = Object.freeze([1, 2, 3, 4]);

export const RATING_LABELS = Object.freeze({
  1: { ko: '다시', en: 'Again', tone: 'danger' },
  2: { ko: '어려움', en: 'Hard', tone: 'warn' },
  3: { ko: '알맞음', en: 'Good', tone: 'accent' },
  4: { ko: '쉬움', en: 'Easy', tone: 'success' },
});

export const RATING_KEYS = Object.freeze({
  1: 'again',
  2: 'hard',
  3: 'good',
  4: 'easy',
});

export const STATE = Object.freeze({
  NEW: 'new',
  LEARNING: 'learning',
  REVIEW: 'review',
  RELEARNING: 'relearning',
});

export const STATE_LABELS = Object.freeze({
  new: '새 단어',
  learning: '학습 중',
  review: '복습',
  relearning: '재학습',
});

/* --- Tunables ------------------------------------------------------------- */
export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

/** Learning / relearning steps, in minutes, before graduating to review. */
export const LEARNING_STEPS_MIN = Object.freeze([1, 5, 10]);

/** Interval (days) granted when a learning card is answered "Easy". */
export const EASY_INTERVAL_DAYS = 4;

/** Interval (days) a graduated learning card gets on "Good". */
export const GRADUATION_INTERVAL_DAYS = 1;

export const MIN_EASE_FACTOR = 1.3;
export const MAX_EASE_FACTOR = 3.5;
export const EASE_BONUS_EASY = 0.15;
export const EASE_PENALTY_HARD = 0.15;
export const EASE_PENALTY_LAPSE = 0.2;
export const EASY_INTERVAL_BONUS = 1.3;
export const DEFAULT_EASE_FACTOR = 2.5;

/* --------------------------------------------------------------------------
   Small helpers
   -------------------------------------------------------------------------- */

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function toMs(now) {
  if (typeof now === 'number') return now;
  if (now instanceof Date) return now.getTime();
  if (typeof now === 'string') {
    const parsed = Date.parse(now);
    return Number.isNaN(parsed) ? Date.now() : parsed;
  }
  return Date.now();
}

const iso = (ms) => new Date(ms).toISOString();

function clampEase(ef) {
  if (!Number.isFinite(ef)) return DEFAULT_EASE_FACTOR;
  return clamp(Math.round(ef * 100) / 100, MIN_EASE_FACTOR, MAX_EASE_FACTOR);
}

/** Index of the current learning step for an interval expressed in minutes. */
export function stepIndexOf(intervalMinutes) {
  const idx = LEARNING_STEPS_MIN.indexOf(Math.trunc(Number(intervalMinutes) || 0));
  if (idx >= 0) return idx;
  const value = Number(intervalMinutes) || 0;
  if (value <= 0) return 0;
  return LEARNING_STEPS_MIN.length - 1;
}

/** True when the card is scheduled at or before `now`. */
export function isDue(card, now = Date.now()) {
  if (!card || !card.dueDate) return false;
  const due = Date.parse(card.dueDate);
  if (Number.isNaN(due)) return false;
  return due <= toMs(now);
}

/** A brand-new card that has never been answered. */
export function createCard(wordId, now = Date.now()) {
  return {
    wordId,
    easeFactor: DEFAULT_EASE_FACTOR,
    interval: 0,
    repetitions: 0,
    dueDate: iso(toMs(now)),
    lastReviewedAt: null,
    lapses: 0,
    state: STATE.NEW,
  };
}

/** Fills in any missing fields so engines never crash on partial records. */
export function normalizeCard(card, wordId) {
  const id = wordId ?? (card && card.wordId);
  if (!id) throw new Error('normalizeCard: wordId가 필요합니다.');
  const state = Object.values(STATE).includes(card?.state) ? card.state : STATE.NEW;
  return {
    wordId: String(id),
    easeFactor: clampEase(card?.easeFactor),
    interval: Number.isFinite(+card?.interval) ? Math.max(0, +card.interval) : 0,
    repetitions: Number.isFinite(+card?.repetitions)
      ? Math.max(0, Math.trunc(+card.repetitions))
      : 0,
    dueDate:
      typeof card?.dueDate === 'string' && !Number.isNaN(Date.parse(card.dueDate))
        ? card.dueDate
        : iso(toMs(Date.now())),
    lastReviewedAt:
      typeof card?.lastReviewedAt === 'string' ? card.lastReviewedAt : null,
    lapses: Number.isFinite(+card?.lapses) ? Math.max(0, Math.trunc(+card.lapses)) : 0,
    state,
    ...(Number.isFinite(+card?.graduationInterval)
      ? { graduationInterval: Math.max(0, +card.graduationInterval) }
      : {}),
  };
}

/* --------------------------------------------------------------------------
   Core SM-2 transition
   -------------------------------------------------------------------------- */

function graduateRelearning(base) {
  const prior = Number.isFinite(+base.graduationInterval) ? +base.graduationInterval : 0;
  return prior > 0 ? Math.max(1, Math.round(prior * 0.5)) : GRADUATION_INTERVAL_DAYS;
}

/**
 * Applies a rating and returns a NEW card object (the input is never mutated).
 * @param {object} card current SRS record (or null for a brand-new card)
 * @param {1|2|3|4} rating
 * @param {number|string|Date} now
 * @returns {object} the next card state
 */
export function applyRating(card, rating, now = Date.now()) {
  const value = Number(rating);
  if (!RATING_ORDER.includes(value)) {
    throw new Error(`applyRating: 잘못된 평가값 ${rating} (1~4 중 하나여야 합니다)`);
  }

  const base = card ? normalizeCard(card) : createCard('__pending__', now);
  const t = toMs(now);
  const next = { ...base };
  const ef = clampEase(base.easeFactor);

  const isLearningish =
    base.state === STATE.NEW ||
    base.state === STATE.LEARNING ||
    base.state === STATE.RELEARNING;

  if (isLearningish) {
    const isRelearn = base.state === STATE.RELEARNING;
    const stayState = isRelearn ? STATE.RELEARNING : STATE.LEARNING;

    if (base.state === STATE.NEW) {
      // First answer on a fresh word: 1 / 5 / 10 minutes, or straight to review.
      const minutes = { 1: LEARNING_STEPS_MIN[0], 2: LEARNING_STEPS_MIN[1], 3: LEARNING_STEPS_MIN[2] };
      if (value === RATING.EASY) {
        next.state = STATE.REVIEW;
        next.interval = EASY_INTERVAL_DAYS;
        next.repetitions = 1;
        next.easeFactor = clampEase(ef + EASE_BONUS_EASY);
        next.dueDate = iso(t + next.interval * DAY_MS);
      } else {
        next.state = stayState;
        next.interval = minutes[value];
        next.repetitions = 0;
        next.dueDate = iso(t + next.interval * MINUTE_MS);
      }
    } else {
      const step = stepIndexOf(base.interval);
      const currentMinutes = LEARNING_STEPS_MIN[step];
      const nextMinutes = LEARNING_STEPS_MIN[step + 1];

      if (value === RATING.AGAIN) {
        next.state = stayState;
        next.interval = LEARNING_STEPS_MIN[0];
        next.repetitions = 0;
        next.dueDate = iso(t + LEARNING_STEPS_MIN[0] * MINUTE_MS);
      } else if (value === RATING.HARD) {
        // Stay on the current step but give it a little more breathing room.
        next.state = stayState;
        next.interval = currentMinutes;
        next.repetitions = base.repetitions;
        next.dueDate = iso(t + Math.max(currentMinutes, Math.round(currentMinutes * 1.5)) * MINUTE_MS);
      } else if (value === RATING.GOOD) {
        if (nextMinutes === undefined) {
          next.state = STATE.REVIEW;
          next.interval = isRelearn ? graduateRelearning(base) : GRADUATION_INTERVAL_DAYS;
          next.repetitions = Math.max(1, base.repetitions + 1);
          next.dueDate = iso(t + next.interval * DAY_MS);
          delete next.graduationInterval;
        } else {
          next.state = stayState;
          next.interval = nextMinutes;
          next.repetitions = base.repetitions;
          next.dueDate = iso(t + nextMinutes * MINUTE_MS);
        }
      } else {
        // EASY — graduate immediately.
        next.state = STATE.REVIEW;
        next.interval = isRelearn ? graduateRelearning(base) : EASY_INTERVAL_DAYS;
        next.repetitions = Math.max(1, base.repetitions + 1);
        next.easeFactor = clampEase(ef + EASE_BONUS_EASY);
        next.dueDate = iso(t + next.interval * DAY_MS);
        delete next.graduationInterval;
      }
    }
  } else {
    // state === 'review'
    const currentDays = Math.max(1, Math.trunc(base.interval) || 1);

    if (value === RATING.AGAIN) {
      next.state = STATE.RELEARNING;
      next.lapses = (base.lapses || 0) + 1;
      next.easeFactor = clampEase(ef - EASE_PENALTY_LAPSE);
      next.graduationInterval = currentDays;
      next.interval = LEARNING_STEPS_MIN[0]; // minutes again
      next.repetitions = 0;
      next.dueDate = iso(t + LEARNING_STEPS_MIN[0] * MINUTE_MS);
    } else if (value === RATING.HARD) {
      next.easeFactor = clampEase(ef - EASE_PENALTY_HARD);
      next.interval = Math.max(currentDays + 1, Math.round(currentDays * 1.2));
      next.repetitions = base.repetitions;
      next.dueDate = iso(t + next.interval * DAY_MS);
    } else if (value === RATING.GOOD) {
      next.interval = Math.max(currentDays + 1, Math.round(currentDays * ef));
      next.repetitions = base.repetitions + 1;
      next.dueDate = iso(t + next.interval * DAY_MS);
    } else {
      next.easeFactor = clampEase(ef + EASE_BONUS_EASY);
      next.interval = Math.max(
        currentDays + 2,
        Math.round(currentDays * ef * EASY_INTERVAL_BONUS)
      );
      next.repetitions = base.repetitions + 1;
      next.dueDate = iso(t + next.interval * DAY_MS);
    }
  }

  next.easeFactor = clampEase(next.easeFactor);
  next.lastReviewedAt = iso(t);
  return next;
}

/** Applies a whole run of ratings in order (handy for tests / simulations). */
export function applyRatings(card, ratings, start = Date.now()) {
  let current = card ? normalizeCard(card) : createCard('__pending__', start);
  const trail = [];
  let cursor = toMs(start);
  for (const rating of ratings) {
    current = applyRating(current, rating, cursor);
    trail.push(current);
    cursor = Date.parse(current.dueDate);
  }
  return { card: current, trail };
}

/* --------------------------------------------------------------------------
   Human-readable interval previews
   -------------------------------------------------------------------------- */

/** Korean interval label for a duration in milliseconds. */
export function formatDuration(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) return '즉시';
  if (value < MINUTE_MS) return `${Math.max(1, Math.round(value / 1000))}초`;
  if (value < HOUR_MS) return `${Math.round(value / MINUTE_MS)}분`;
  if (value < DAY_MS) return `${Math.round(value / HOUR_MS)}시간`;

  const days = value / DAY_MS;
  if (days < 30) return `${Math.round(days)}일`;
  if (days < 365) return `${Math.max(1, Math.round(days / 30))}개월`;
  const years = days / 365;
  return `${years >= 10 ? Math.round(years) : Math.round(years * 10) / 10}년`;
}

/**
 * Korean labels shown on the four rating buttons.
 * @returns {{again:object, hard:object, good:object, easy:object, labels:object}}
 */
export function previewIntervals(card, now = Date.now()) {
  const base = card ? normalizeCard(card) : createCard('__preview__', now);
  const t = toMs(now);
  const build = (rating) => {
    const next = applyRating(base, rating, t);
    const due = Date.parse(next.dueDate);
    const ms = Math.max(0, due - t);
    return {
      rating,
      key: RATING_KEYS[rating],
      label: formatDuration(ms),
      ms,
      state: next.state,
      interval: next.interval,
      easeFactor: next.easeFactor,
    };
  };

  const again = build(RATING.AGAIN);
  const hard = build(RATING.HARD);
  const good = build(RATING.GOOD);
  const easy = build(RATING.EASY);

  return {
    again,
    hard,
    good,
    easy,
    labels: {
      again: again.label,
      hard: hard.label,
      good: good.label,
      easy: easy.label,
    },
  };
}

/* --------------------------------------------------------------------------
   Study queue builder
   -------------------------------------------------------------------------- */

function matchesFilters(entry, filters) {
  if (filters.subject && filters.subject !== 'ALL') {
    const subjects = Array.isArray(entry.s) ? entry.s : [entry.s].filter(Boolean);
    if (!subjects.includes(filters.subject)) return false;
  }
  if (filters.ataChapter && filters.ataChapter !== 'ALL') {
    if ((entry.a || '') !== filters.ataChapter) return false;
  }
  if (filters.type && filters.type !== 'ALL') {
    if ((entry.y || '') !== filters.type) return false;
  }
  if (filters.tier && filters.tier !== 'ALL') {
    if ((entry.r || '') !== filters.tier) return false;
  }
  return true;
}

function tally(entries, pick) {
  const out = {};
  for (const entry of entries) {
    const key = pick(entry) || '(미지정)';
    out[key] = (out[key] || 0) + 1;
  }
  return out;
}

/**
 * Builds today's study queue.
 *
 * @param {Array<object>} indexEntries compact `index.json` entries
 * @param {Map<string,object>|object} srsMap wordId -> SRS record
 * @param {object} [options]
 * @param {'ALL'|string} [options.subject]
 * @param {'ALL'|string} [options.ataChapter]
 * @param {'ALL'|string} [options.type]
 * @param {'ALL'|string} [options.tier]
 * @param {number} [options.dailyNewLimit=20]
 * @param {number} [options.dailyReviewLimit=200]
 * @param {number} [options.newIntroducedToday=0]
 * @param {number|string|Date} [options.now=Date.now()]
 * @param {boolean} [options.bookmarksOnly=false]
 * @param {Set<string>|null} [options.bookmarkIds]
 * @param {Set<string>|null} [options.wrongIds]
 * @param {'ALL'|'new'|'learning'|'review'|'bookmarked'|'wrong'} [options.studyStatus='ALL']
 * @returns {{dueCards:Array, newCards:Array, counts:object}}
 */
export function buildStudyQueue(indexEntries, srsMap, options = {}) {
  const entries = Array.isArray(indexEntries) ? indexEntries : [];
  const map =
    srsMap instanceof Map
      ? srsMap
      : new Map(Object.entries(srsMap && typeof srsMap === 'object' ? srsMap : {}));

  const t = toMs(options.now ?? Date.now());
  const dailyNewLimit = Math.max(0, Number(options.dailyNewLimit ?? 20) || 0);
  const dailyReviewLimit = Math.max(0, Number(options.dailyReviewLimit ?? 200) || 0);
  const newIntroducedToday = Math.max(0, Number(options.newIntroducedToday ?? 0) || 0);
  const filters = {
    subject: options.subject || 'ALL',
    ataChapter: options.ataChapter || 'ALL',
    type: options.type || 'ALL',
    tier: options.tier || 'ALL',
  };
  const studyStatus = options.studyStatus || 'ALL';
  const bookmarkIds = options.bookmarkIds instanceof Set ? options.bookmarkIds : null;
  const wrongIds = options.wrongIds instanceof Set ? options.wrongIds : null;

  const matched = [];
  const dueCards = [];
  const freshCards = [];

  for (const entry of entries) {
    if (!entry || !entry.i) continue;
    if (!matchesFilters(entry, filters)) continue;

    const record = map.get(entry.i);
    const state = record ? record.state : STATE.NEW;

    if (options.bookmarksOnly && !(bookmarkIds && bookmarkIds.has(entry.i))) continue;

    if (studyStatus !== 'ALL') {
      if (studyStatus === 'bookmarked') {
        if (!(bookmarkIds && bookmarkIds.has(entry.i))) continue;
      } else if (studyStatus === 'wrong') {
        if (!(wrongIds && wrongIds.has(entry.i))) continue;
      } else if (studyStatus === 'new') {
        if (record && record.state !== STATE.NEW) continue;
      } else if (studyStatus === 'learning') {
        if (state !== STATE.LEARNING && state !== STATE.RELEARNING) continue;
      } else if (studyStatus === 'review') {
        if (state !== STATE.REVIEW) continue;
      }
    }

    matched.push(entry);

    const isNew = !record || record.state === STATE.NEW;
    if (isNew) {
      freshCards.push(entry);
    } else if (record.dueDate && Date.parse(record.dueDate) <= t) {
      dueCards.push({ entry, card: record, dueAt: Date.parse(record.dueDate) });
    }
  }

  dueCards.sort((a, b) => a.dueAt - b.dueAt);
  const limitedDue = dueCards.slice(0, dailyReviewLimit);

  const remainingNew = Math.max(0, dailyNewLimit - newIntroducedToday);
  const limitedNew = freshCards.slice(0, remainingNew);

  return {
    dueCards: limitedDue.map((item) => item.entry),
    newCards: limitedNew,
    counts: {
      matched: matched.length,
      dueTotal: dueCards.length,
      due: limitedDue.length,
      freshTotal: freshCards.length,
      new: limitedNew.length,
      total: limitedDue.length + limitedNew.length,
      newLimitApplied: freshCards.length > limitedNew.length,
      reviewLimitApplied: dueCards.length > limitedDue.length,
      bySubject: tally(matched, (e) => (Array.isArray(e.s) ? e.s[0] : e.s)),
      byType: tally(matched, (e) => e.y),
      byAta: tally(matched, (e) => e.a),
      byTier: tally(matched, (e) => e.r),
    },
    now: t,
  };
}

/** Convenience: how many cards are due right now (for nav badges). */
export function countDue(indexEntries, srsMap, now = Date.now()) {
  const t = toMs(now);
  const map =
    srsMap instanceof Map
      ? srsMap
      : new Map(Object.entries(srsMap && typeof srsMap === 'object' ? srsMap : {}));
  let due = 0;
  for (const entry of indexEntries || []) {
    const record = map.get(entry?.i);
    if (!record || record.state === STATE.NEW || !record.dueDate) continue;
    const parsed = Date.parse(record.dueDate);
    if (!Number.isNaN(parsed) && parsed <= t) due++;
  }
  return due;
}