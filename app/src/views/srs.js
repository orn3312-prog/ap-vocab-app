/* ==========================================================================
   A&P Vocab — SRS Review View (#/srs)
   ---------------------------------------------------------------------------
   SM-2 review sessions scoped STRICTLY to studied words
   (dailyPlan.buildDailySrsReviewPool): Day 1 reviews exactly the words
   studied in today's flashcards (capped by the daily flashcard limit),
   Day 2+ reviews from the cumulative studied pool with an interactive
   count picker. Reveal flow with interval previews, 1–4 rating keys,
   in-session re-queue of "Again" cards, live nav badge refresh and a
   celebratory completion summary.

   Daily Study Plan (v2): every rated card of Today's session is recorded in
   Today's `studyDay.reviewedWordIds`, a Day selector strip offers past-day
   review (과거 일차 복기 모드 — union of that day's reviewed + flashcard
   words, never touching Today's quotas) and tomorrow's reviews stay locked
   (🔒 내일 복습 잠금) until the day arrives.
   Session persistence (v1.13.0): Today's SRS session (word order, cursor,
   ratings, completion) is persisted in STORE.META under `srsSessions`
   (keyed `subject|ataChapter`, riding along in JSON backup/restore — no
   schema bump). Re-entering resumes mid-session at the exact card, or —
   when the session was completed — re-opens in Completed Browse Mode at
   the final card with ←/→ backward-forward walking and a shuffle-reset.
   Resume validation (v1.14.0): a saved session survives whenever its
   unique word count still equals the pool's `activeCount` AND every word
   is inside the FULL studied pool (`allStudiedIds`, pre-slice) — rating
   card #1 ("쉬움" → dueDate +4d) can never reset an in-progress session
   even when `totalStudied > activeCount`. Filter changes, Settings limit
   changes and resetAll() still invalidate the session cleanly.
   Step back & re-rate (v1.15.0): ← 직전 단어 / ArrowLeft during an active
   (or past-day) session steps back to the previous card with its meaning and
   all 4 rating buttons revealed. A per-session `preRatingCards` snapshot
   applies SM-2 exactly once from the ORIGINAL pre-rating state on any re-rate
   ("Again" re-queue copies are added/removed cleanly; session/daily stats
   never double-count). `다음 단어 →` still defers UNRATED cards to the back
   of the queue; a stepped-back already-rated card simply steps forward.
   ========================================================================== */

import * as store from '../db/store.js';
import * as loader from '../data/loader.js';
import * as srs from '../engine/srs.js';
import * as dailyPlan from '../engine/dailyPlan.js';
import { shuffle } from '../engine/quiz.js';
import { consumeRoutePreset } from '../router.js';
import {
  el,
  fmt,
  head,
  dataBanner,
  emptyState,
  badge,
  ataBadge,
  wordBadges,
  wordDetailBody,
  createFilterBar,
  createNeighborBar,
  showWordDetail,
  onKey,
  tap,
} from './shared.js';

const RATING_TONE_CLASS = {
  danger: 'btn--danger',
  warn: 'btn--amber',
  accent: 'btn--primary',
  success: 'btn--primary',
};

const RATING_BADGE_CLASS = {
  danger: 'badge--danger',
  warn: 'badge--amber',
  accent: 'badge--accent',
  success: 'badge--success',
};

export async function renderSrs(root, ctx) {
  /* Shared preset store + hash query params (`#/srs?ata=ATA%2029`). */
  const preset = consumeRoutePreset(ctx, 'srs');

  root.appendChild(head('SRS 복습', 'SM-2 알고리즘으로 오늘 복습할 카드를 정렬했습니다. Space 로 정답을 확인하세요.'));

  const banner = dataBanner(ctx);
  if (banner) root.appendChild(banner);

  if (!loader.isAvailable()) {
    if (loader.getState().status !== loader.STATUS.LOADING) {
      root.appendChild(emptyState('⏰', '복습할 카드가 없습니다.', '단어 데이터가 준비되면 SRS 복습이 활성화됩니다.'));
    }
    return;
  }

  /* --- Session state -------------------------------------------------------- */
  let srsMap = new Map();
  let bookmarkIds = new Set();
  let queue = []; // [{ entry, card|null, bucket }]
  let cursor = 0;
  let revealed = false;
  let sessionStats = { reviewed: 0, learned: 0, again: 0 };
  /** Reviewed cards this session: { entry, rating, ratingLabel, tone } */
  let history = [];
  /** Cards the user deferred ("보류") to the back of the queue this session. */
  let deferredCount = 0;
  /** Day 2+ count-picker choice (null = respect Settings' dailyReviewLimit). */
  let selectedCount = null;
  /** Last studied-pool build for Today's SRS mode (null in past-day review). */
  let currentPool = null;
  /** Ratings made this session: wordId -> 1..4 (persisted with the session). */
  let ratings = {};
  /** wordId -> SRS record snapshot taken BEFORE the word's first rating in
      this session (null for brand-new words). A re-rate always recomputes
      from this snapshot, so SM-2 applies exactly once — never double. */
  let preRatingCards = new Map();
  /** True once Today's session ran off the end of its queue (all rated). */
  let sessionCompleted = false;
  /** Completed Browse Mode — a finished session re-opened for backward review. */
  let completedBrowse = false;
  /** In-memory mirror of STORE.META's `srsSessions` map (`subject|ata` keyed). */
  let savedSessions = {};

  async function loadContext() {
    const [srsAll, bookmarks] = await Promise.all([
      store.getAllSrs().catch(() => new Map()),
      store.getAllBookmarks().catch(() => new Map()),
    ]);
    srsMap = srsAll;
    bookmarkIds = new Set(bookmarks.keys());
  }
  await loadContext();

  /* Fresh on every view entry — a Settings change (30 → 10 …) applies at once. */
  let settings = await store.getAllSettings().catch(() => store.DEFAULT_SETTINGS);

  /* --- Daily plan context ---------------------------------------------------- */
  let allStudyDays = [];
  try {
    allStudyDays = await store.getAllStudyDays();
  } catch (_) {
    allStudyDays = [];
  }
  const todayDate = store.todayKey();
  const planToday = dailyPlan.resolveOrCreateTodayPlan(
    allStudyDays,
    loader.getIndexEntries(),
    srsMap,
    settings,
    todayDate
  );
  if (planToday.isNew || planToday.needsAutoRefresh) {
    try {
      await store.saveStudyDay(planToday.day);
    } catch (_) {
      /* storage may be unavailable — the view still works in-memory */
    }
  }
  /** Mutable ref to Today's study-day record (reviewedWordIds grow as rated). */
  let todayPlanDay = planToday.day;
  const daysForLock = allStudyDays.filter((day) => day && day.date !== planToday.day.date);
  daysForLock.push(todayPlanDay);
  const accessibleDays = dailyPlan.getAccessibleDays(daysForLock, todayDate);
  const todayDayNumber = planToday.day.dayNumber;
  const planEntryMap = new Map();
  for (const entry of loader.getIndexEntries()) planEntryMap.set(entry.i, entry);
  /** null = Today's session · number = past-day review mode (Day K). */
  let reviewMode = null;

  /* --- Counters + progress --------------------------------------------------- */
  const countersEl = el('div', { class: 'srs-counters' });
  const progressWrap = el('div', { class: 'progress srs-progress' }, [
    el('div', { class: 'progress__bar', id: 'srs-progress-bar' }),
  ]);
  const progressLabel = el('span', { class: 'u-subtle', text: '' });

  function counterChip(label, value, cls = '') {
    return el('span', { class: `srs-counter ${cls}`.trim() }, [
      el('strong', { text: fmt(value) }),
      el('span', { text: label }),
    ]);
  }

  function renderCounters() {
    const remaining = completedBrowse ? 0 : Math.max(0, queue.length - cursor);
    const dueRemaining = completedBrowse
      ? 0
      : queue.slice(cursor).filter((item) => item.bucket === 'due').length;
    const poolTotal = currentPool ? currentPool.totalStudied : queue.length;

    countersEl.replaceChildren(
      counterChip('복습 대기', dueRemaining, 'srs-counter--accent'),
      counterChip('오늘 복습 대상', remaining, ''),
      counterChip('누적 학습 풀', poolTotal, 'srs-counter--violet')
    );

    const total = sessionTotal;
    const done = completedBrowse ? total : total - remaining;
    const bar = progressWrap.querySelector('.progress__bar');
    if (bar) bar.style.width = total > 0 ? `${Math.round((done / total) * 100)}%` : '0%';
    progressLabel.textContent = total > 0 ? `${fmt(done)} / ${fmt(total)} 완료` : '';
  }

  /* --- Deck filters ----------------------------------------------------------- */
  const filterBar = createFilterBar({
    showSubject: true,
    showAta: true,
    showType: false,
    showTier: false,
    showStudyStatus: false,
    initial: {
      subject: (preset && preset.subject) || 'ALL',
      ataChapter: (preset && preset.ataChapter) || 'ALL',
    },
    /* A filter change resets the count picker so the default (Settings'
       dailyReviewLimit) applies again to the narrowed studied pool. */
    onChange: () => {
      selectedCount = null;
      rebuildQueue();
    },
  });

  /* --- Studied-pool info bar (Day 1 scope note / Day 2+ count picker) -------- */
  const poolInfoEl = el('div', { class: 'srs-pool-slot u-hidden' });

  function renderPoolInfo() {
    poolInfoEl.replaceChildren();
    const pool = currentPool;
    if (reviewMode !== null || !pool || pool.totalStudied === 0) {
      poolInfoEl.classList.add('u-hidden');
      return;
    }
    poolInfoEl.classList.remove('u-hidden');

    if (pool.isDayOne) {
      poolInfoEl.appendChild(
        el('div', { class: 'banner banner--info srs-pool-banner' }, [
          el('strong', {
            text: `Day 1 복습 범위: 오늘 학습한 ${fmt(pool.activeCount)}단어 (플래시카드 설정과 동일)`,
          }),
        ])
      );
      return;
    }

    /* Day 2+ — interactive count picker over the cumulative studied pool. */
    const chips = el('div', { class: 'preset-chips srs-pool-chips' });
    for (const n of pool.countOptions) {
      chips.appendChild(
        el('button', {
          class: `preset-chip${n === pool.activeCount ? ' is-active' : ''}`,
          type: 'button',
          text: n === pool.totalStudied ? `전체 (${fmt(n)}개)` : `${fmt(n)}개`,
          onclick: () => {
            if (selectedCount === n) return;
            selectedCount = n;
            rebuildQueue();
          },
        })
      );
    }
    poolInfoEl.appendChild(
      el('div', { class: 'srs-pool-bar' }, [
        el('span', {
          class: 'srs-pool-bar__label',
          text: `누적 학습 ${fmt(pool.totalStudied)}단어 중 복습 수량:`,
        }),
        chips,
      ])
    );
  }

  /* --- Day selector strip (Today + past-day review; tomorrow locked) ---------- */
  const dayStrip = el('div', {
    class: 'day-strip u-hidden',
    role: 'tablist',
    'aria-label': '학습 일차 선택',
  });
  const reviewBadgeSlot = el('div', { class: 'plan-banners u-hidden' });

  function shortDate(date) {
    return typeof date === 'string' && date.length >= 10
      ? `${date.slice(5, 7)}/${date.slice(8, 10)}`
      : date || '';
  }

  function renderDayStrip() {
    dayStrip.replaceChildren();
    if (!accessibleDays.length) return;
    dayStrip.classList.remove('u-hidden');

    const todayChip = el('button', {
      class: `day-chip${reviewMode === null ? ' is-active' : ''}`,
      type: 'button',
      role: 'tab',
      'aria-selected': reviewMode === null ? 'true' : 'false',
      onclick: () => exitReviewMode(),
    }, [
      el('span', {
        class: 'day-chip__label',
        text: `오늘의 SRS 복습 · Day ${todayDayNumber}`,
      }),
      el('span', {
        class: 'day-chip__meta',
        text: `${shortDate(todayDate)} · 오늘`,
      }),
    ]);
    dayStrip.appendChild(todayChip);

    for (const day of accessibleDays) {
      if (day.dayNumber === todayDayNumber) continue;
      const isActive = reviewMode === day.dayNumber;
      dayStrip.appendChild(
        el('button', {
          class: `day-chip${isActive ? ' is-active' : ''}`,
          type: 'button',
          role: 'tab',
          'aria-selected': isActive ? 'true' : 'false',
          onclick: () => enterReviewMode(day.dayNumber),
        }, [
          el('span', { class: 'day-chip__label', text: `Day ${day.dayNumber}` }),
          el('span', { class: 'day-chip__meta', text: `${shortDate(day.date)} · 복기` }),
        ])
      );
    }

    /* Strict future-day lock — tomorrow's review cannot be opened. */
    dayStrip.appendChild(
      el('span', { class: 'day-chip day-chip--locked', 'aria-disabled': 'true' }, [
        el('span', { class: 'day-chip__label', text: '🔒 내일 복습 잠금' }),
        el('span', { class: 'day-chip__meta', text: `Day ${todayDayNumber + 1} · 내일 열림` }),
      ])
    );
  }

  function renderReviewBadge() {
    reviewBadgeSlot.replaceChildren();
    if (reviewMode === null) {
      reviewBadgeSlot.classList.add('u-hidden');
      return;
    }
    reviewBadgeSlot.classList.remove('u-hidden');
    reviewBadgeSlot.appendChild(
      el('div', { class: 'banner banner--info plan-banner' }, [
        el('div', { class: 'u-grow' }, [
          el('strong', { text: `📖 Day ${reviewMode} 복기 모드` }),
          el('div', {
            class: 'u-subtle',
            text: `오늘(Day ${todayDayNumber})의 신규/복습 한도에 영향을 주지 않습니다.`,
          }),
        ]),
        el('button', {
          class: 'btn btn--sm',
          type: 'button',
          text: `오늘의 SRS 복습 (Day ${todayDayNumber})으로 돌아가기`,
          onclick: () => exitReviewMode(),
        }),
      ])
    );
  }

  /* --- Queue ------------------------------------------------------------------- */
  let sessionTotal = 0;

  /* --- Today's session persistence (STORE.META `srsSessions`) --------------------
     Keyed `subject|ataChapter`; each record is
     { date, wordIds, cursor, completed, ratings, selectedCount, updatedAt,
       stats, deferredCount }. Lives in the meta store, so JSON backup/restore
     carries it automatically — DB_VERSION / SCHEMA_VERSION stay at 2. */

  /** STORE.META `srsSessions` key for the current filter scope. */
  function sessionKey() {
    const values = filterBar.getValues();
    return `${values.subject || 'ALL'}|${values.ataChapter || 'ALL'}`;
  }

  /** Loads the persisted `srsSessions` map (best-effort; empty on failure). */
  async function loadSessions() {
    try {
      const raw = await store.getSetting('srsSessions', null);
      savedSessions =
        raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    } catch (_) {
      savedSessions = {};
    }
  }

  /**
   * Persists TODAY's session state under `srsSessions[key]`. Best-effort:
   * a storage hiccup never blocks the review flow. Past-day review mode
   * never touches Today's session.
   */
  async function persistSession() {
    if (reviewMode !== null) return;
    try {
      const key = sessionKey();
      const sessions = { ...savedSessions };
      /* v1.14.0: a session that ran off the end of its queue is ALWAYS
         persisted as completed — even if `sessionCompleted` was missed by
         some future code path (cursor >= queue.length with cards present). */
      const ranOffEnd = queue.length > 0 && cursor >= queue.length;
      sessions[key] = {
        date: todayDate,
        wordIds: queue.map((item) => String(item.entry.i)),
        cursor: completedBrowse
          ? Math.max(0, queue.length - 1)
          : Math.min(Math.max(0, cursor), queue.length),
        completed: sessionCompleted === true || ranOffEnd,
        ratings: { ...ratings },
        selectedCount:
          selectedCount != null && Number(selectedCount) > 0
            ? Number(selectedCount)
            : null,
        stats: {
          reviewed: sessionStats.reviewed,
          learned: sessionStats.learned,
          again: sessionStats.again,
        },
        deferredCount,
        updatedAt: new Date().toISOString(),
      };
      savedSessions = sessions;
      await store.setSetting('srsSessions', sessions);
    } catch (_) {
      /* storage may be unavailable — the session still works in-memory */
    }
  }

  /** Recomputes a resumed queue item's bucket from its fresh SRS record. */
  function bucketFor(card) {
    if (!card || card.state === 'new') return 'unrated';
    return card.dueDate && Date.parse(card.dueDate) <= Date.now() ? 'due' : 'practice';
  }

  /** Rebuilds the 직전 단어 neighbor history from restored ratings. */
  function rebuildHistoryFromRatings() {
    const out = [];
    for (let i = 0; i < cursor && i < queue.length; i++) {
      const item = queue[i];
      const rating = ratings[String(item.entry.i)];
      if (rating === undefined || rating === null) continue;
      const meta = srs.RATING_LABELS[rating] || null;
      out.push({
        entry: item.entry,
        rating,
        ratingLabel: meta ? meta.ko : String(rating),
        tone: meta ? meta.tone : '',
      });
    }
    return out;
  }

  /**
   * Today's SRS mode — rebuild the queue from the STRICT studied pool
   * (dailyPlan.buildDailySrsReviewPool). Unstudied dictionary words can
   * never enter this queue; Day 1 is capped at the daily flashcard limit
   * and Day 2+ follows `selectedCount` / Settings' dailyReviewLimit.
   *
   * `{ restore: true }` (view entry / back from past-day review) resumes a
   * same-day saved session whose word-id set still matches the fresh pool —
   * exact order, cursor and ratings; a completed session re-opens in
   * Completed Browse Mode at the final card. Any pool change (Settings
   * limits, newly studied words, count-picker choice) invalidates the saved
   * session and rebuilds cleanly from the new pool.
   */
  async function rebuildQueue(options = {}) {
    const restore = options.restore === true;

    /* Always honour the latest Settings (e.g. 30 → 10 review cap). */
    settings = await store.getAllSettings().catch(() => settings);

    if (restore && reviewMode === null) await loadSessions();

    const values = filterBar.getValues();
    const saved =
      restore && reviewMode === null ? savedSessions[sessionKey()] : null;
    const savedUsable =
      Boolean(saved) &&
      saved.date === todayDate &&
      Array.isArray(saved.wordIds) &&
      saved.wordIds.length > 0;
    /* A saved Day 2+ count-picker choice must be replayed for the pool
       comparison, or activeCount would always mismatch the saved session. */
    const poolSelectedCount =
      savedUsable && Number(saved.selectedCount) > 0
        ? Number(saved.selectedCount)
        : selectedCount;

    const poolOptions = {
      todayDayNumber,
      dailyNewLimit: settings.dailyNewLimit ?? 20,
      dailyReviewLimit: settings.dailyReviewLimit ?? 200,
      selectedCount: poolSelectedCount,
      subject: values.subject,
      ataChapter: values.ataChapter,
    };
    const pool = dailyPlan.buildDailySrsReviewPool(
      accessibleDays,
      loader.getIndexEntries(),
      srsMap,
      poolOptions
    );

    /* --- Resume a matching saved session (exact order + cursor) ------------
       v1.14.0 resume rule: the saved session stays valid when its UNIQUE
       word count still equals the pool's `activeCount` AND every saved word
       is inside the FULL studied pool (`allStudiedIds`, pre-slice). The old
       `sameIdSet(pool.items, saved.wordIds)` check compared against the
       freshly sorted top-N slice — when `totalStudied > activeCount` (e.g.
       16 studied vs a 10-card Day 1 cap), rating card #1 "쉬움" pushed its
       dueDate +4d out of the top 10 and the session was wiped back to
       `1 / 10`. With the pre-slice check the session resumes exactly where
       it left off, while filter changes / Settings limits / resetAll()
       (activeCount mismatch or ids outside the studied pool) still rebuild
       cleanly. */
    let restored = false;
    if (savedUsable) {
      const savedIds = saved.wordIds.map(String);
      const uniqueSavedIds = [...new Set(savedIds)];
      const allStudiedSet = new Set((pool.allStudiedIds || []).map(String));
      const poolStillMatches =
        uniqueSavedIds.length === pool.activeCount &&
        uniqueSavedIds.every((id) => allStudiedSet.has(id));
      if (poolStillMatches) {
        const resumed = [];
        const seenIds = new Set();
        for (const id of savedIds) {
          const entry = planEntryMap.get(id);
          if (!entry) break;
          const card = srsMap.get(id) || null;
          if (seenIds.has(id)) {
            /* A word listed twice can only be a pending "Again" re-queue
               copy (fresh pools are deduped) — re-tag it so a later re-rate
               removes the copy cleanly instead of inflating sessionTotal. */
            resumed.push({ entry, card, bucket: 'practice', isAgainCopy: true });
          } else {
            resumed.push({ entry, card, bucket: bucketFor(card) });
          }
          seenIds.add(id);
        }
        if (resumed.length === savedIds.length) {
          currentPool = pool;
          queue = resumed;
          sessionTotal = queue.length;
          ratings =
            saved.ratings && typeof saved.ratings === 'object'
              ? { ...saved.ratings }
              : {};
          sessionStats = {
            reviewed: Math.max(0, Math.trunc(Number(saved.stats?.reviewed)) || 0),
            learned: Math.max(0, Math.trunc(Number(saved.stats?.learned)) || 0),
            again: Math.max(0, Math.trunc(Number(saved.stats?.again)) || 0),
          };
          deferredCount = Math.max(0, Math.trunc(Number(saved.deferredCount)) || 0);
          selectedCount =
            saved.selectedCount != null && Number(saved.selectedCount) > 0
              ? Number(saved.selectedCount)
              : null;
          sessionCompleted = saved.completed === true;
          if (sessionCompleted) {
            /* Completed re-entry — never restart at 1/N; open the final card
               in Completed Browse Mode. */
            completedBrowse = true;
            cursor = Math.max(0, queue.length - 1);
          } else {
            completedBrowse = false;
            cursor = Math.min(
              Math.max(0, Math.trunc(Number(saved.cursor)) || 0),
              queue.length - 1
            );
          }
          revealed = false;
          history = rebuildHistoryFromRatings();
          restored = true;
        }
      }
    }

    if (!restored) {
      /* Pool changed (or no usable save) → a clean fresh session, persisted
         immediately so a reload resumes exactly here. */
      let freshPool = pool;
      if (poolSelectedCount !== selectedCount) {
        freshPool = dailyPlan.buildDailySrsReviewPool(
          accessibleDays,
          loader.getIndexEntries(),
          srsMap,
          { ...poolOptions, selectedCount }
        );
      }
      currentPool = freshPool;
      queue = freshPool.items.map((item) => ({
        entry: item.entry,
        card: item.card,
        bucket: item.bucket,
      }));
      sessionTotal = queue.length;
      cursor = 0;
      revealed = false;
      sessionStats = { reviewed: 0, learned: 0, again: 0 };
      history = [];
      deferredCount = 0;
      ratings = {};
      preRatingCards = new Map();
      completedBrowse = false;
      sessionCompleted = false;
      await persistSession();
    }

    renderPoolInfo();
    render();
  }

  /* --- Rendering ------------------------------------------------------------------ */
  const stage = el('div', { class: 'srs-stage' });

  root.appendChild(dayStrip);
  root.appendChild(reviewBadgeSlot);
  root.appendChild(filterBar.root);
  root.appendChild(poolInfoEl);
  root.appendChild(countersEl);
  root.appendChild(progressWrap);
  root.appendChild(progressLabel);
  root.appendChild(stage);

  /* --------------------------------------------------------------------------
     Past-day review mode (과거 일차 복기) — read-only union of that day's
     words. Ratings still update the real SRS cards, but Today's study-day
     quotas/progress are never touched in this mode.
     -------------------------------------------------------------------------- */

  function enterReviewMode(dayNumber) {
    const day = accessibleDays.find((item) => item.dayNumber === dayNumber);
    if (!day || day.dayNumber === todayDayNumber) return;
    reviewMode = dayNumber;
    currentPool = null; /* past-day review has no studied-pool scope */

    /* Queue = reviewed + flashcard words of that day, deduped, in order. */
    const nowMs = Date.now();
    const ids = [];
    const seen = new Set();
    for (const id of [
      ...(Array.isArray(day.reviewedWordIds) ? day.reviewedWordIds : []),
      ...(Array.isArray(day.flashcardWordIds) ? day.flashcardWordIds : []),
    ]) {
      const key = String(id);
      if (seen.has(key)) continue;
      seen.add(key);
      const entry = planEntryMap.get(key);
      if (!entry) continue;
      const card = srsMap.get(key) || null;
      const bucket =
        !card || card.state === 'new'
          ? 'unrated'
          : card.dueDate && Date.parse(card.dueDate) <= nowMs
            ? 'due'
            : 'practice';
      ids.push({ entry, card, bucket });
    }

    queue = ids;
    sessionTotal = queue.length;
    cursor = 0;
    revealed = false;
    sessionStats = { reviewed: 0, learned: 0, again: 0 };
    history = [];
    deferredCount = 0;
    /* Today's session state never leaks into past-day review. */
    ratings = {};
    preRatingCards = new Map();
    completedBrowse = false;
    sessionCompleted = false;

    filterBar.root.classList.add('u-hidden');
    renderDayStrip();
    renderReviewBadge();
    renderPoolInfo();
    render();
  }

  function exitReviewMode() {
    if (reviewMode === null) return;
    reviewMode = null;
    filterBar.root.classList.remove('u-hidden');
    renderDayStrip();
    renderReviewBadge();
    /* Resume Today's saved session (order + cursor) on the way back. */
    rebuildQueue({ restore: true });
  }

  /** Shared ☆/★ bookmark toggle row used by the live card and browse mode. */
  function makeBookmarkButton(entry) {
    const bookmarkBtn = el('button', {
      class: `btn btn--sm btn--ghost ${bookmarkIds.has(entry.i) ? 'is-on' : ''}`,
      type: 'button',
      text: bookmarkIds.has(entry.i) ? '★ 북마크 해제' : '☆ 북마크 (B)',
      onclick: async () => {
        try {
          const on = await store.toggleBookmark(entry.i);
          if (on) bookmarkIds.add(entry.i);
          else bookmarkIds.delete(entry.i);
          bookmarkBtn.textContent = on ? '★ 북마크 해제' : '☆ 북마크 (B)';
          bookmarkBtn.classList.toggle('is-on', on);
        } catch (err) {
          ctx.toast(`북마크 실패: ${err.message}`, 'danger');
        }
      },
    });
    return bookmarkBtn;
  }

  function render() {
    renderCounters();
    stage.replaceChildren();

    if (!queue.length) {
      /* Nothing studied yet → a friendly "start flashcards" prompt instead
         of pretending the review session is complete. */
      if (reviewMode === null && currentPool && currentPool.totalStudied === 0) {
        renderStudiedEmptyState();
        return;
      }
      renderCompletion();
      return;
    }
    /* Completed Browse Mode — the finished session re-opened at its last
       card with ←/→ backward-forward walking (never restarts at 1/N). */
    if (completedBrowse && reviewMode === null) {
      renderCompletedBrowse();
      return;
    }
    if (cursor >= queue.length) {
      renderCompletion();
      return;
    }

    const item = queue[cursor];
    const entry = item.entry;

    const card = el('div', { class: 'srs-card' });
    card.appendChild(el('div', { class: 'srs-card__top' }, [wordBadges(entry)]));
    card.appendChild(el('div', { class: 'srs-card__term', text: entry.t || '' }));

    /* Stepped-back (already-rated) card — a subtle pill shows the previous
       rating so a 1-tap re-rating is obvious ("다시 선택하면 변경됩니다"). */
    const currentRating = ratings[String(entry.i)];
    const isRatedCard = currentRating !== undefined && currentRating !== null;
    if (isRatedCard) {
      const ratingMeta = srs.RATING_LABELS[currentRating] || null;
      card.appendChild(
        el('div', { class: 'srs-card__status' }, [
          badge(
            ratingMeta
              ? `이전 평가: ${ratingMeta.ko} · 다시 선택하면 변경됩니다`
              : '이전 평가 있음 · 다시 선택하면 변경됩니다',
            RATING_BADGE_CLASS[ratingMeta ? ratingMeta.tone : ''] || 'badge--outline'
          ),
        ])
      );
    }

    if (!revealed) {
      const revealBtn = el('button', {
        class: 'btn btn--primary btn--block',
        type: 'button',
        text: '정답 보기 (Space)',
      });
      tap(revealBtn, () => {
        revealed = true;
        render();
      });
      card.appendChild(revealBtn);
    } else {
      card.appendChild(renderAnswer(entry, item));
    }

    /* Bookmark row. */
    const actionNodes = [makeBookmarkButton(entry)];
    /* Past-day review has no "defer" concept — plain forward navigation only.
       An already-rated (stepped-back) card is never deferred either, so its
       보류 button disappears — a finished card can't re-enter the queue. */
    if (reviewMode === null && !isRatedCard) {
      actionNodes.push(
        el('button', {
          class: 'btn btn--sm btn--ghost',
          type: 'button',
          text: '이 단어 보류 (S)',
          onclick: () => deferCurrent(),
        })
      );
    }
    card.appendChild(el('div', { class: 'u-row srs-card__actions' }, actionNodes));

    stage.appendChild(card);
    stage.appendChild(renderNeighborBar());
    renderCounters();
  }

  /**
   * ← 직전 단어 (click = step back to the previous card for a 1-tap re-rate,
   * rating badge, "상세" peeks the detail modal) /
   * 다음 단어 (click = defer an UNRATED current card to the queue end, plain
   * forward step on a stepped-back already-rated card, "미리보기" peeks).
   */
  function renderNeighborBar() {
    const currentItem = queue[cursor];
    const currentRating = currentItem ? ratings[String(currentItem.entry.i)] : undefined;
    const currentRated = currentRating !== undefined && currentRating !== null;

    /* Previous CARD in the queue (cursor - 1) — stepping back works all the
       way to card 0, not just along the session's rating history. */
    const prevItem = cursor > 0 ? queue[cursor - 1] : null;
    const prevRating = prevItem ? ratings[String(prevItem.entry.i)] : undefined;
    const prevMeta =
      prevRating !== undefined && prevRating !== null
        ? srs.RATING_LABELS[prevRating] || null
        : null;

    const prev = prevItem
      ? {
          term: prevItem.entry.t || '',
          sub: prevItem.entry.k || '',
          badge: prevMeta
            ? badge(prevMeta.ko, RATING_BADGE_CLASS[prevMeta.tone] || 'badge--outline')
            : null,
          hint: '클릭해 이전 단어로 돌아가기',
          actionLabel: '상세',
          onAction: () => showWordDetail(ctx, prevItem.entry.i),
          onClick: () => stepBack(),
        }
      : null;

    const nextItem = cursor + 1 < queue.length ? queue[cursor + 1] : null;

    const next = nextItem
      ? {
          term: nextItem.entry.t || '',
          badge: ataBadge(nextItem.entry.a),
          /* Unrated current card → defer-to-back (the beloved behavior);
             stepped-back already-rated card → plain forward step. */
          hint:
            reviewMode === null
              ? currentRated
                ? '클릭해 다음 카드로'
                : '클릭해 보류 후 다음으로'
              : '클릭해 다음으로',
          actionLabel: '미리보기',
          onAction: () => showWordDetail(ctx, nextItem.entry.i),
          onClick: () => {
            if (reviewMode !== null || currentRated) advanceForward();
            else deferCurrent();
          },
        }
      : null;

    return createNeighborBar({
      className: 'srs-neighbor',
      prevLabel: '직전 단어',
      nextLabel: '다음 단어',
      prev,
      next,
    });
  }

  /** Moves the current (unknown) card to the back of the queue and advances.
      Already-rated (stepped-back) cards are never deferred — a plain forward
      step applies instead, so a finished card can't re-enter the queue. */
  function deferCurrent() {
    if (cursor + 1 >= queue.length) return;
    const current = queue[cursor];
    if (current && ratings[String(current.entry.i)] !== undefined) {
      advanceForward();
      return;
    }
    const [item] = queue.splice(cursor, 1);
    queue.push(item);
    deferredCount += 1;
    revealed = false;
    ctx.toast('현재 단어를 큐 뒤로 보냈습니다', 'info');
    persistSession();
    render();
  }

  /** Steps back to the previous card (cursor - 1), revealed for a 1-tap
      re-rating — available whenever cursor > 0 (Today + past-day review). */
  function stepBack() {
    if (cursor <= 0) return;
    cursor -= 1;
    /* The previously seen card's meaning + all 4 rating buttons are visible
       immediately, so changing its rating is a single tap. */
    revealed = true;
    persistSession();
    render();
  }

  /** Plain forward step WITHOUT deferring — used on a stepped-back
      already-rated card and in past-day review. The next card opens revealed
      only when it was already rated earlier this session. */
  function advanceForward() {
    if (cursor + 1 >= queue.length) return;
    cursor += 1;
    const nextItem = queue[cursor];
    revealed = Boolean(nextItem) && ratings[String(nextItem.entry.i)] !== undefined;
    persistSession();
    render();
  }

  function renderAnswer(entry, item) {
    const wrap = el('div', { class: 'u-stack' });

    /* Load the full record asynchronously; show a skeleton meanwhile. */
    const detailSlot = el('div', { class: 'u-row' }, [
      el('span', { class: 'spinner' }),
      el('span', { class: 'u-subtle', text: '불러오는 중…' }),
    ]);
    wrap.appendChild(detailSlot);

    loader
      .getWordById(entry.i)
      .then((record) => {
        if (!stage.isConnected) return;
        detailSlot.replaceChildren(wordDetailBody(record || entry));
      })
      .catch(() => {
        detailSlot.replaceChildren(wordDetailBody(entry));
      });

    /* Rating buttons with live interval previews. */
    const previews = srs.previewIntervals(item.card);
    const rateGrid = el('div', { class: 'srs-rate-grid' });
    for (const rating of srs.RATING_ORDER) {
      const label = srs.RATING_LABELS[rating];
      const preview = previews[srs.RATING_KEYS[rating]];
      const btn = el('button', {
        class: `btn srs-rate-btn ${RATING_TONE_CLASS[label.tone] || ''}`,
        type: 'button',
        dataset: { rating: String(rating) },
        onclick: () => rate(entry, item, rating),
      }, [
        el('strong', { text: `${rating} ${label.ko}` }),
        el('span', { class: 'srs-rate-btn__interval', text: preview.label }),
      ]);
      rateGrid.appendChild(btn);
    }
    wrap.appendChild(rateGrid);
    /* Already-rated (stepped-back) cards can't be deferred — no S hint. */
    const ratedHere = ratings[String(entry.i)] !== undefined;
    wrap.appendChild(
      el('div', {
        class: 'u-subtle u-center',
        text:
          reviewMode === null && !ratedHere
            ? '키보드: 1 다시 · 2 어려움 · 3 알맞음 · 4 쉬움 · S 보류'
            : '키보드: 1 다시 · 2 어려움 · 3 알맞음 · 4 쉬움',
      })
    );
    return wrap;
  }

  async function rate(entry, item, rating) {
    try {
      const wordId = entry.i;
      const ratingKey = String(wordId);
      const prevRating = ratings[ratingKey];
      const wasAlreadyRated = prevRating !== undefined && prevRating !== null;

      /* First rating of this word in this session → snapshot its ORIGINAL
         SRS record (null for brand-new words) BEFORE the rating lands, so a
         later re-rate recomputes from the pre-rating state and SM-2 applies
         exactly once — never double. New cards still carry no record yet:
         the snapshot stays null and `srs.createCard` seeds below. */
      if (!preRatingCards.has(wordId)) {
        preRatingCards.set(wordId, item.card ? { ...item.card } : null);
      }
      const baseCard = preRatingCards.has(wordId)
        ? preRatingCards.get(wordId) || srs.createCard(wordId)
        : item.card || srs.createCard(wordId);
      const isNew = baseCard.state === 'new';

      const next = srs.applyRating(baseCard, rating);
      await store.saveSrs(next);
      srsMap.set(wordId, next);

      /* Keep every queue copy of this word on the freshly computed card so
         interval previews stay truthful when the user steps back again. */
      for (const q of queue) {
        if (String(q.entry.i) === ratingKey) q.card = next;
      }

      const ratingMeta = srs.RATING_LABELS[rating] || null;
      const wasAgain = prevRating === srs.RATING.AGAIN;
      const nowAgain = rating === srs.RATING.AGAIN;

      if (wasAlreadyRated) {
        /* --- RE-RATE (stepped back to an already-rated card) ------------
           SM-2 applies ONCE from the snapshot above; the daily/session
           review counters never double-count and the "Again" re-queue copy
           is added / removed so `sessionTotal` stays truthful. */
        if (wasAgain && !nowAgain) {
          /* 다시 → 어려움/알맞음/쉬움: drop the pending re-queue copy. */
          const copyIndex = queue.findIndex(
            (q, idx) =>
              idx > cursor && q.isAgainCopy && String(q.entry.i) === ratingKey
          );
          if (copyIndex >= 0) {
            queue.splice(copyIndex, 1);
            sessionTotal = Math.max(0, sessionTotal - 1);
          }
        } else if (
          !wasAgain &&
          nowAgain &&
          (next.state === 'learning' || next.state === 'relearning')
        ) {
          /* 어려움/알맞음/쉬움 → 다시: re-queue within this session unless a
             copy is already pending for this word. */
          const hasCopy = queue.some(
            (q, idx) =>
              idx > cursor && q.isAgainCopy && String(q.entry.i) === ratingKey
          );
          if (!hasCopy) {
            queue.push({ entry, card: next, bucket: 'practice', isAgainCopy: true });
            sessionTotal += 1;
          }
        }
        if (wasAgain !== nowAgain) {
          sessionStats.again = Math.max(0, sessionStats.again + (nowAgain ? 1 : -1));
        }

        ratings[ratingKey] = rating;
        /* Keep the 직전 단어 history entry's label/tone in sync. */
        const histEntry = history.find((h) => String(h.entry.i) === ratingKey);
        if (histEntry) {
          histEntry.rating = rating;
          histEntry.ratingLabel = ratingMeta ? ratingMeta.ko : String(rating);
          histEntry.tone = ratingMeta ? ratingMeta.tone : '';
        }

        if (typeof ctx.refreshBadge === 'function') ctx.refreshBadge();
        ctx.toast(
          `${entry.t} 평가를 '${ratingMeta ? ratingMeta.ko : rating}'(으)로 변경했습니다`,
          'success'
        );
        cursor += 1;
        const nextItem = queue[cursor];
        /* The card ahead may already be rated (the user walked past it) —
           then it opens revealed, exactly like a re-rated card does. */
        revealed = Boolean(nextItem) && ratings[String(nextItem.entry.i)] !== undefined;
        if (cursor >= queue.length) sessionCompleted = true;
        await persistSession();
        render();
        return;
      }

      /* --- FIRST rating of this word in this session --------------------- */
      const patch = { reviewed: 1 };
      if (isNew) patch.learned = 1;
      await store.bumpDailyStats(store.todayKey(), patch);

      /* Today's session — remember the rated word inside Today's study-day
         record (best-effort; a storage hiccup never blocks the rating). */
      if (reviewMode === null) {
        try {
          if (!todayPlanDay) {
            const resolved = dailyPlan.resolveOrCreateTodayPlan(
              allStudyDays,
              loader.getIndexEntries(),
              srsMap,
              settings,
              todayDate
            );
            if (resolved.isNew || resolved.needsAutoRefresh) {
              await store.saveStudyDay(resolved.day);
            }
            todayPlanDay = resolved.day;
          }
          if (todayPlanDay) {
            await store.recordStudyDayReview(todayPlanDay.date, entry.i);
          }
        } catch (_) {
          /* best-effort */
        }
      }
      sessionStats.reviewed += 1;
      if (isNew) sessionStats.learned += 1;
      if (nowAgain) sessionStats.again += 1;

      /* Remember what was just reviewed for the 직전 단어 neighbor card. */
      history.push({
        entry,
        rating,
        ratingLabel: ratingMeta ? ratingMeta.ko : String(rating),
        tone: ratingMeta ? ratingMeta.tone : '',
      });

      /* Re-queue "Again" learning cards within this session — tagged so a
         later re-rate can remove the copy cleanly. */
      if (
        nowAgain &&
        (next.state === 'learning' || next.state === 'relearning')
      ) {
        queue.push({ entry, card: next, bucket: 'practice', isAgainCopy: true });
        sessionTotal += 1;
      }

      if (typeof ctx.refreshBadge === 'function') ctx.refreshBadge();

      ratings[ratingKey] = rating;
      cursor += 1;
      revealed = false;
      /* Ran off the end of the queue → Today's session is complete. */
      if (cursor >= queue.length) sessionCompleted = true;
      await persistSession();
      render();
    } catch (err) {
      ctx.toast(`평가 저장 실패: ${err.message}`, 'danger');
    }
  }

  /**
   * Friendly empty state for Today's SRS mode when the STRICT studied pool
   * is empty — the user has not studied a single (matching) word yet, so we
   * point them at the flashcards instead of showing "복습 완료".
   */
  function renderStudiedEmptyState() {
    const values = filterBar.getValues();
    const subject = values.subject || 'ALL';
    const ataChapter = values.ataChapter || 'ALL';
    const filtered = subject !== 'ALL' || ataChapter !== 'ALL';

    const cta = el('button', {
      class: 'btn btn--primary',
      type: 'button',
      text: filtered ? '🃏 해당 플래시카드 먼저 학습하기' : '🃏 오늘의 플래시카드 시작하기',
      onclick: () => {
        if (filtered) {
          ctx.router.navigate('flashcards', { preset: { subject, ataChapter } });
        } else {
          ctx.router.navigate('flashcards');
        }
      },
    });

    stage.appendChild(
      emptyState(
        '📚',
        filtered
          ? '이 과목/챕터에서 학습한 단어가 아직 없습니다'
          : '아직 복습할 학습 단어가 없습니다',
        filtered
          ? '선택한 과목/챕터의 플래시카드를 먼저 학습하면 여기서 바로 복습할 수 있습니다.'
          : '먼저 오늘의 플래시카드에서 단어를 학습하면 여기서 바로 복습할 수 있습니다.',
        cta
      )
    );
  }

  function renderCompletion() {
    const isReview = reviewMode !== null;
    const summary = el('div', { class: 'card srs-complete' }, [
      el('div', { class: 'card__body u-stack u-center' }, [
        el('div', { class: 'srs-complete__emoji', text: '🎉' }),
        el('h2', {
          text: isReview
            ? `수고하세요! Day ${reviewMode} 복기를 완료했습니다.`
            : '수고하세요! 오늘 세션을 완료했습니다.',
        }),
        el('div', { class: 'u-row u-center' }, [
          badge(`복습 ${fmt(sessionStats.reviewed)}장`, 'badge--accent'),
          badge(`새 단어 ${fmt(sessionStats.learned)}개`, 'badge--amber'),
          badge(`다시 ${fmt(sessionStats.again)}회`, 'badge--danger'),
          deferredCount ? badge(`보류 ${fmt(deferredCount)}장`, 'badge--outline') : null,
        ]),
        el('div', { class: 'u-row u-center' }, [
          isReview
            ? el('button', {
                class: 'btn btn--primary',
                type: 'button',
                text: `오늘의 SRS 복습 (Day ${todayDayNumber})으로 돌아가기`,
                onclick: () => exitReviewMode(),
              })
            : el('button', {
                class: 'btn btn--primary',
                type: 'button',
                text: '새 큐 만들기',
                onclick: () => rebuildQueue(),
              }),
          el('button', {
            class: 'btn',
            type: 'button',
            text: '퀴즈로 이동',
            onclick: () => {
              ctx.router.navigate('quiz');
            },
          }),
          el('button', {
            class: 'btn btn--home',
            type: 'button',
            text: '🏠 홈으로',
            onclick: () => ctx.router.navigate('dashboard'),
          }),
        ]),
        /* Today's finished session — step back through the last word right
           away, or reshuffle the whole queue for a fresh run. */
        !isReview && queue.length > 0
          ? el('div', { class: 'u-row u-center srs-complete__resume' }, [
              el('button', {
                class: 'btn btn--sm',
                type: 'button',
                text: `← 마지막 단어(${queue.length}/${queue.length})부터 뒤로 확인`,
                onclick: () => enterCompletedBrowse(),
              }),
              el('button', {
                class: 'btn btn--sm btn--primary',
                type: 'button',
                text: '🔀 순서 섞어 다시 복습 (리셋)',
                onclick: () => shuffleReset(),
              }),
            ])
          : null,
      ]),
    ]);
    stage.appendChild(summary);
  }

  /* --------------------------------------------------------------------------
     Completed Browse Mode — a finished Today's session re-opened at its
     final card (cursor = queue.length - 1) with a completed banner, saved
     rating badges, ←/→ backward-forward walking and the shuffle reset.
     -------------------------------------------------------------------------- */

  /** 🎉 banner right above the final card (re-entry + browse mode). */
  function renderCompletedBanner() {
    return el('div', { class: 'banner banner--success srs-complete-banner' }, [
      el('div', { class: 'u-grow' }, [
        el('strong', {
          text: `🎉 오늘 SRS 복습을 완료했습니다! (${queue.length} / ${queue.length})`,
        }),
        el('div', {
          class: 'u-subtle',
          text: '뒤로가기로 방금 복습한 단어를 다시 확인하거나, 순서를 섞어 새로 복습할 수 있습니다.',
        }),
      ]),
      /* v1.14.0: quick exit back to Home next to the shuffle reset. */
      el('div', { class: 'u-row srs-complete-banner__actions' }, [
        el('button', {
          class: 'btn btn--sm btn--home',
          type: 'button',
          text: '🏠 홈으로',
          onclick: () => ctx.router.navigate('dashboard'),
        }),
        el('button', {
          class: 'btn btn--primary',
          type: 'button',
          text: '🔀 순서 섞어 다시 복습 (리셋)',
          onclick: () => shuffleReset(),
        }),
      ]),
    ]);
  }

  /** The final card in browse mode: rating badge, term, reveal, bookmark. */
  function renderCompletedBrowse() {
    if (cursor < 0) cursor = 0;
    if (cursor > queue.length - 1) cursor = queue.length - 1;

    stage.appendChild(renderCompletedBanner());

    const item = queue[cursor];
    const entry = item.entry;
    const rating = ratings[String(entry.i)];
    const ratingMeta =
      rating !== undefined && rating !== null ? srs.RATING_LABELS[rating] || null : null;

    const card = el('div', { class: 'srs-card srs-card--browse' });
    card.appendChild(el('div', { class: 'srs-card__top' }, [wordBadges(entry)]));
    card.appendChild(
      el('div', { class: 'srs-card__status' }, [
        badge(`${fmt(cursor + 1)} / ${fmt(queue.length)}`, 'badge--accent'),
        ratingMeta
          ? badge(
              `복습 평가: ${ratingMeta.ko}`,
              RATING_BADGE_CLASS[ratingMeta.tone] || 'badge--outline'
            )
          : badge('평가 없음', 'badge--outline'),
      ])
    );
    card.appendChild(el('div', { class: 'srs-card__term', text: entry.t || '' }));

    if (!revealed) {
      const revealBtn = el('button', {
        class: 'btn btn--primary btn--block',
        type: 'button',
        text: '정답 보기 (Space)',
      });
      tap(revealBtn, () => {
        revealed = true;
        render();
      });
      card.appendChild(revealBtn);
    } else {
      /* Read-only answer view — the session is already rated. */
      const detailSlot = el('div', { class: 'u-row' }, [
        el('span', { class: 'spinner' }),
        el('span', { class: 'u-subtle', text: '불러오는 중…' }),
      ]);
      loader
        .getWordById(entry.i)
        .then((record) => {
          if (!stage.isConnected) return;
          detailSlot.replaceChildren(wordDetailBody(record || entry));
        })
        .catch(() => {
          if (!stage.isConnected) return;
          detailSlot.replaceChildren(wordDetailBody(entry));
        });
      card.appendChild(
        el('div', { class: 'u-stack' }, [
          detailSlot,
          el('div', {
            class: 'u-subtle u-center',
            text: '오늘 세션에서 복습을 마친 단어입니다 — 다시 풀려면 순서를 섞어 리셋하세요.',
          }),
          el('div', { class: 'u-row srs-card__actions' }, [
            el('button', {
              class: 'btn btn--sm btn--ghost',
              type: 'button',
              text: '접기 (Space)',
              onclick: () => {
                revealed = false;
                render();
              },
            }),
          ]),
        ])
      );
    }

    card.appendChild(
      el('div', { class: 'u-row srs-card__actions' }, [makeBookmarkButton(entry)])
    );

    stage.appendChild(card);
    stage.appendChild(renderBrowseNeighborBar());
    renderCounters();
  }

  /** ← 이전 단어 / 다음 단어 → strip — walks the finished session (click or ←/→). */
  function renderBrowseNeighborBar() {
    const ratingBadgeFor = (wordId) => {
      const rating = ratings[String(wordId)];
      const meta =
        rating !== undefined && rating !== null ? srs.RATING_LABELS[rating] || null : null;
      return meta ? badge(meta.ko, RATING_BADGE_CLASS[meta.tone] || 'badge--outline') : null;
    };

    const slot = (item, pos) =>
      item
        ? {
            term: item.entry.t || '',
            sub: item.entry.k || '',
            badge: ratingBadgeFor(item.entry.i),
            hint: '클릭해 이동',
            actionLabel: '상세',
            onAction: () => showWordDetail(ctx, item.entry.i),
            onClick: () => browseTo(pos),
          }
        : null;

    return createNeighborBar({
      className: 'srs-neighbor',
      prevLabel: '이전 단어',
      nextLabel: '다음 단어',
      prev: slot(cursor > 0 ? queue[cursor - 1] : null, cursor - 1),
      next: slot(cursor + 1 < queue.length ? queue[cursor + 1] : null, cursor + 1),
      prevEmpty: '첫 번째 단어입니다',
      nextEmpty: '마지막 단어입니다',
    });
  }

  /** Walks the completed session to `pos` (clamped, reveal reset). */
  function browseTo(pos) {
    const target = Math.min(Math.max(0, pos), Math.max(0, queue.length - 1));
    if (target === cursor) return;
    cursor = target;
    revealed = false;
    render();
  }

  /** Enters Completed Browse Mode at the final card (completion screen). */
  function enterCompletedBrowse() {
    if (!queue.length) return;
    sessionCompleted = true;
    completedBrowse = true;
    cursor = queue.length - 1;
    revealed = false;
    persistSession();
    render();
  }

  /**
   * 🔀 순서 섞어 다시 복습 (리셋) — fresh Fisher-Yates order (retried up to
   * 5×, swapped once if still identical, so the change is visible) plus a
   * full session reset: cursor 0, ratings/history/stats cleared, the freshly
   * shuffled session persisted immediately.
   */
  function shuffleReset() {
    const orderOf = (list) => list.map((item) => String(item.entry.i)).join('|');
    if (queue.length >= 2) {
      const before = orderOf(queue);
      let mixed = queue;
      for (let attempt = 0; attempt < 5; attempt++) {
        mixed = shuffle(queue);
        if (orderOf(mixed) !== before) break;
      }
      if (orderOf(mixed) === before) {
        /* Still identical after 5 tries — swap two positions so the user
           visibly sees the order truly changed. */
        mixed = mixed.slice();
        [mixed[0], mixed[1]] = [mixed[1], mixed[0]];
      }
      queue = mixed;
    }
    sessionTotal = queue.length;
    cursor = 0;
    revealed = false;
    completedBrowse = false;
    sessionCompleted = false;
    history = [];
    ratings = {};
    preRatingCards = new Map();
    deferredCount = 0;
    sessionStats = { reviewed: 0, learned: 0, again: 0 };
    persistSession();
    ctx.toast('순서를 섞어 복습을 초기화했습니다!', 'success');
    render();
  }

  /* --- Keyboard ------------------------------------------------------------------- */
  root.tabIndex = -1;
  onKey(root, (event) => {
    if (!queue.length) return;

    /* Completed Browse Mode — ← / → walk the finished cards, Space flips. */
    if (completedBrowse && reviewMode === null) {
      if (event.key === 'ArrowLeft') {
        if (cursor > 0) {
          event.preventDefault();
          browseTo(cursor - 1);
        }
      } else if (event.key === 'ArrowRight') {
        if (cursor < queue.length - 1) {
          event.preventDefault();
          browseTo(cursor + 1);
        }
      } else if (
        (event.key === ' ' || event.key === 'Enter') &&
        !(event.target && (event.target.tagName === 'BUTTON' || event.target.tagName === 'A'))
      ) {
        event.preventDefault();
        revealed = !revealed;
        render();
      }
      return;
    }

    if (cursor >= queue.length) return;
    switch (event.key) {
      case ' ':
      case 'Enter':
        if (event.target && (event.target.tagName === 'BUTTON' || event.target.tagName === 'A')) return;
        if (!revealed) {
          event.preventDefault();
          revealed = true;
          render();
        }
        break;
      case '1':
      case '2':
      case '3':
      case '4':
        if (!revealed) return;
        event.preventDefault();
        rate(queue[cursor].entry, queue[cursor], Number(event.key));
        break;
      case 'ArrowLeft':
        /* Step back to the previous card (cursor - 1) — revealed for a 1-tap
           re-rating, all the way to card 0. */
        if (cursor > 0) {
          event.preventDefault();
          stepBack();
        }
        break;
      case 'ArrowRight': {
        /* On a stepped-back already-rated card: plain forward step (never
           defers a finished card). On an unrated card the defer-to-back flow
           stays click / `S`-only — ArrowRight must not skip it silently. */
        const currentItem = queue[cursor];
        if (currentItem && ratings[String(currentItem.entry.i)] !== undefined) {
          event.preventDefault();
          advanceForward();
        }
        break;
      }
      case 'b':
      case 'B': {
        const entry = queue[cursor].entry;
        store
          .toggleBookmark(entry.i)
          .then((on) => {
            if (on) bookmarkIds.add(entry.i);
            else bookmarkIds.delete(entry.i);
            render();
          })
          .catch((err) => ctx.toast(`북마크 실패: ${err.message}`, 'danger'));
        break;
      }
      case 's':
      case 'S':
        /* Deferring is disabled in past-day review mode. */
        if (reviewMode !== null) return;
        event.preventDefault();
        deferCurrent();
        break;
      default:
        break;
    }
  });

  root.focus({ preventScroll: true });
  renderDayStrip();
  renderReviewBadge();
  /* View entry — resume Today's persisted SRS session when it still matches
     the fresh pool (mid-session cursor, or Completed Browse Mode). */
  rebuildQueue({ restore: true });
}