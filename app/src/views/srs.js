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
   ========================================================================== */

import * as store from '../db/store.js';
import * as loader from '../data/loader.js';
import * as srs from '../engine/srs.js';
import * as dailyPlan from '../engine/dailyPlan.js';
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
    const remaining = Math.max(0, queue.length - cursor);
    const dueRemaining = queue.slice(cursor).filter((item) => item.bucket === 'due').length;
    const poolTotal = currentPool ? currentPool.totalStudied : queue.length;

    countersEl.replaceChildren(
      counterChip('복습 대기', dueRemaining, 'srs-counter--accent'),
      counterChip('오늘 복습 대상', remaining, ''),
      counterChip('누적 학습 풀', poolTotal, 'srs-counter--violet')
    );

    const total = sessionTotal;
    const done = total - remaining;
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

  /**
   * Today's SRS mode — rebuild the queue from the STRICT studied pool
   * (dailyPlan.buildDailySrsReviewPool). Unstudied dictionary words can
   * never enter this queue; Day 1 is capped at the daily flashcard limit
   * and Day 2+ follows `selectedCount` / Settings' dailyReviewLimit.
   */
  async function rebuildQueue() {
    /* Always honour the latest Settings (e.g. 30 → 10 review cap). */
    settings = await store.getAllSettings().catch(() => settings);

    const values = filterBar.getValues();
    const pool = dailyPlan.buildDailySrsReviewPool(
      accessibleDays,
      loader.getIndexEntries(),
      srsMap,
      {
        todayDayNumber,
        dailyNewLimit: settings.dailyNewLimit ?? 20,
        dailyReviewLimit: settings.dailyReviewLimit ?? 200,
        selectedCount,
        subject: values.subject,
        ataChapter: values.ataChapter,
      }
    );
    currentPool = pool;

    queue = pool.items.map((item) => ({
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
    rebuildQueue();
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
    if (cursor >= queue.length) {
      renderCompletion();
      return;
    }

    const item = queue[cursor];
    const entry = item.entry;

    const card = el('div', { class: 'srs-card' });
    card.appendChild(el('div', { class: 'srs-card__top' }, [wordBadges(entry)]));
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
      card.appendChild(renderAnswer(entry, item));
    }

    /* Bookmark row. */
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
    const deferBtn = el('button', {
      class: 'btn btn--sm btn--ghost',
      type: 'button',
      text: '이 단어 보류 (S)',
      onclick: () => deferCurrent(),
    });
    /* Past-day review has no "defer" concept — plain forward navigation only. */
    const actionNodes = [bookmarkBtn];
    if (reviewMode === null) actionNodes.push(deferBtn);
    card.appendChild(el('div', { class: 'u-row srs-card__actions' }, actionNodes));

    stage.appendChild(card);
    stage.appendChild(renderNeighborBar());
    renderCounters();
  }

  /**
   * ← 직전 단어 (rating badge, click = detail modal) /
   * 다음 단어 (click = defer current card to the queue end, "미리보기" peeks).
   */
  function renderNeighborBar() {
    const prevItem = history.length ? history[history.length - 1] : null;
    const nextItem = cursor + 1 < queue.length ? queue[cursor + 1] : null;

    const prev = prevItem
      ? {
          term: prevItem.entry.t || '',
          sub: prevItem.entry.k || '',
          badge: badge(
            prevItem.ratingLabel,
            RATING_BADGE_CLASS[prevItem.tone] || 'badge--outline'
          ),
          onClick: () => showWordDetail(ctx, prevItem.entry.i),
        }
      : null;

    const next = nextItem
      ? {
          term: nextItem.entry.t || '',
          badge: ataBadge(nextItem.entry.a),
          hint: reviewMode === null ? '클릭해 보류 후 다음으로' : '클릭해 다음으로',
          actionLabel: '미리보기',
          onAction: () => showWordDetail(ctx, nextItem.entry.i),
          onClick: () => (reviewMode === null ? deferCurrent() : advanceNext()),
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

  /** Moves the current (unknown) card to the back of the queue and advances. */
  function deferCurrent() {
    if (cursor + 1 >= queue.length) return;
    const [item] = queue.splice(cursor, 1);
    queue.push(item);
    deferredCount += 1;
    revealed = false;
    ctx.toast('현재 단어를 큐 뒤로 보냈습니다', 'info');
    render();
  }

  /** Plain forward step (used by past-day review, where deferring is off). */
  function advanceNext() {
    if (cursor + 1 >= queue.length) return;
    cursor += 1;
    revealed = false;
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
    wrap.appendChild(
      el('div', {
        class: 'u-subtle u-center',
        text:
          reviewMode === null
            ? '키보드: 1 다시 · 2 어려움 · 3 알맞음 · 4 쉬움 · S 보류'
            : '키보드: 1 다시 · 2 어려움 · 3 알맞음 · 4 쉬움',
      })
    );
    return wrap;
  }

  async function rate(entry, item, rating) {
    try {
      /* New cards carry no record yet — seed one with the real wordId so the
         rating is stored against the word (never the engine '__pending__' id). */
      const current = item.card || srs.createCard(entry.i);
      const isNew = current.state === 'new';
      const next = srs.applyRating(current, rating);
      await store.saveSrs(next);

      const patch = { reviewed: 1 };
      if (isNew) patch.learned = 1;
      await store.bumpDailyStats(store.todayKey(), patch);

      srsMap.set(entry.i, next);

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
      if (rating === srs.RATING.AGAIN) sessionStats.again += 1;

      /* Remember what was just reviewed for the 직전 단어 neighbor card. */
      const ratingMeta = srs.RATING_LABELS[rating] || null;
      history.push({
        entry,
        rating,
        ratingLabel: ratingMeta ? ratingMeta.ko : String(rating),
        tone: ratingMeta ? ratingMeta.tone : '',
      });

      /* Re-queue "Again" learning cards within this session. */
      if (
        rating === srs.RATING.AGAIN &&
        (next.state === 'learning' || next.state === 'relearning')
      ) {
        queue.push({ entry, card: next, bucket: 'practice' });
        sessionTotal += 1;
      }

      if (typeof ctx.refreshBadge === 'function') ctx.refreshBadge();

      cursor += 1;
      revealed = false;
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
        ]),
      ]),
    ]);
    stage.appendChild(summary);
  }

  /* --- Keyboard ------------------------------------------------------------------- */
  root.tabIndex = -1;
  onKey(root, (event) => {
    if (!queue.length || cursor >= queue.length) return;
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
  rebuildQueue();
}