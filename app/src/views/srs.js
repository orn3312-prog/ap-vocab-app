/* ==========================================================================
   A&P Vocab — SRS Review View (#/srs)
   ---------------------------------------------------------------------------
   SM-2 study session built with srs.buildStudyQueue(): due reviews + today's
   new-card allowance, reveal flow with interval previews, 1–4 rating keys,
   in-session re-queue of "Again" cards, live nav badge refresh and a
   celebratory completion summary.
   ========================================================================== */

import * as store from '../db/store.js';
import * as loader from '../data/loader.js';
import * as srs from '../engine/srs.js';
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
  let queue = []; // [{ entry, card|null }]
  let cursor = 0;
  let revealed = false;
  let sessionStats = { reviewed: 0, learned: 0, again: 0 };
  /** Reviewed cards this session: { entry, rating, ratingLabel, tone } */
  let history = [];
  /** Cards the user deferred ("보류") to the back of the queue this session. */
  let deferredCount = 0;

  async function loadContext() {
    const [srsAll, bookmarks] = await Promise.all([
      store.getAllSrs().catch(() => new Map()),
      store.getAllBookmarks().catch(() => new Map()),
    ]);
    srsMap = srsAll;
    bookmarkIds = new Set(bookmarks.keys());
  }
  await loadContext();

  const settings = await store.getAllSettings().catch(() => store.DEFAULT_SETTINGS);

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
    const remaining = queue.length - cursor;
    const dueRemaining = queue.slice(cursor).filter((item) => item.card && item.card.state !== 'new').length;
    const newRemaining = queue.slice(cursor).filter((item) => !item.card || item.card.state === 'new').length;
    const learningCount = [...srsMap.values()].filter(
      (rec) => rec.state === 'learning' || rec.state === 'relearning'
    ).length;

    countersEl.replaceChildren(
      counterChip('복습 대기', dueRemaining, 'srs-counter--accent'),
      counterChip('학습 중', learningCount, 'srs-counter--violet'),
      counterChip('새 카드', newRemaining, 'srs-counter--amber')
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
    onChange: () => rebuildQueue(),
  });

  /* --- Queue ------------------------------------------------------------------- */
  let sessionTotal = 0;

  function rebuildQueue() {
    const values = filterBar.getValues();
    const result = srs.buildStudyQueue(loader.getIndexEntries(), srsMap, {
      subject: values.subject,
      ataChapter: values.ataChapter,
      dailyNewLimit: settings.dailyNewLimit ?? 20,
      dailyReviewLimit: settings.dailyReviewLimit ?? 200,
    });

    queue = [
      ...result.dueCards.map((entry) => ({ entry, card: srsMap.get(entry.i) || null })),
      ...result.newCards.map((entry) => ({ entry, card: null })),
    ];
    sessionTotal = queue.length;
    cursor = 0;
    revealed = false;
    sessionStats = { reviewed: 0, learned: 0, again: 0 };
    history = [];
    deferredCount = 0;
    render();
  }

  /* --- Rendering ------------------------------------------------------------------ */
  const stage = el('div', { class: 'srs-stage' });

  root.appendChild(filterBar.root);
  root.appendChild(countersEl);
  root.appendChild(progressWrap);
  root.appendChild(progressLabel);
  root.appendChild(stage);

  function render() {
    renderCounters();
    stage.replaceChildren();

    if (!queue.length) {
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
    card.appendChild(el('div', { class: 'u-row srs-card__actions' }, [bookmarkBtn, deferBtn]));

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
          hint: '클릭해 보류 후 다음으로',
          actionLabel: '미리보기',
          onAction: () => showWordDetail(ctx, nextItem.entry.i),
          onClick: () => deferCurrent(),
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
      el('div', { class: 'u-subtle u-center', text: '키보드: 1 다시 · 2 어려움 · 3 알맞음 · 4 쉬움 · S 보류' })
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
        queue.push({ entry, card: next });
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

  function renderCompletion() {
    const summary = el('div', { class: 'card srs-complete' }, [
      el('div', { class: 'card__body u-stack u-center' }, [
        el('div', { class: 'srs-complete__emoji', text: '🎉' }),
        el('h2', { text: '수고하세요! 오늘 세션을 완료했습니다.' }),
        el('div', { class: 'u-row u-center' }, [
          badge(`복습 ${fmt(sessionStats.reviewed)}장`, 'badge--accent'),
          badge(`새 단어 ${fmt(sessionStats.learned)}개`, 'badge--amber'),
          badge(`다시 ${fmt(sessionStats.again)}회`, 'badge--danger'),
          deferredCount ? badge(`보류 ${fmt(deferredCount)}장`, 'badge--outline') : null,
        ]),
        el('div', { class: 'u-row u-center' }, [
          el('button', {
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
        event.preventDefault();
        deferCurrent();
        break;
      default:
        break;
    }
  });

  root.focus({ preventScroll: true });
  rebuildQueue();
}