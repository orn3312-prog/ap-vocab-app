/* ==========================================================================
   A&P Vocab — Flashcards View (#/flashcards)
   ---------------------------------------------------------------------------
   Filterable deck with a crisp flippable card, lazy full-record loading with
   next-card prefetch, bookmark toggle, quick SRS rating and keyboard
   shortcuts (Space/Enter flip, ←/→ navigate, B bookmark).
   ========================================================================== */

import * as store from '../db/store.js';
import * as loader from '../data/loader.js';
import * as srs from '../engine/srs.js';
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

const PREFETCH_COUNT = 3;

export async function renderFlashcards(root, ctx) {
  /* Shared preset store + hash query params (`?ata=ATA%2029&subject=...`). */
  const preset = consumeRoutePreset(ctx, 'flashcards');

  root.appendChild(head('플래시카드', '정/면 카드를 넘기며 단어를 익히세요. Space 키로 뒤집을 수 있습니다.'));

  const banner = dataBanner(ctx);
  if (banner) root.appendChild(banner);

  if (!loader.isAvailable()) {
    if (loader.getState().status !== loader.STATUS.LOADING) {
      root.appendChild(emptyState('🃏', '카드를 만들 단어가 없습니다.', '데이터가 준비되면 플래시카드가 활성화됩니다.'));
    }
    return;
  }

  /* --- Study context (for status filters / bookmarks / quick SRS) --------- */
  let srsMap = new Map();
  let bookmarkIds = new Set();
  let wrongIds = new Set();

  async function loadStudyContext() {
    const [srs, bookmarks, wrong] = await Promise.all([
      store.getAllSrs().catch(() => new Map()),
      store.getAllBookmarks().catch(() => new Map()),
      store.getAllWrongNotes().catch(() => new Map()),
    ]);
    srsMap = srs;
    bookmarkIds = new Set(bookmarks.keys());
    wrongIds = new Set(wrong.keys());
  }
  await loadStudyContext();

  /* --- Deck state ---------------------------------------------------------- */
  let deck = [];
  let cursor = 0;
  let flipped = false;
  let shuffleOn = false;
  /** id -> full word record (prefetch cache) */
  const recordCache = new Map();

  const counterEl = el('span', { class: 'badge badge--outline fc-counter', text: '— / —' });

  const shuffleToggle = el('label', { class: 'switch' }, [
    el('input', {
      type: 'checkbox',
      onchange: (event) => {
        shuffleOn = event.target.checked;
        buildDeck();
      },
    }),
    el('span', { text: '셔플' }),
  ]);

  const filterBar = createFilterBar({
    initial: preset || {},
    onChange: () => buildDeck(),
    extra: [
      {
        label: '',
        node: el('div', { class: 'field' }, [
          el('label', { text: ' ' }),
          shuffleToggle,
        ]),
      },
    ],
  });

  const cardArea = el('div', { class: 'fc-area' });
  const neighborArea = el('div', { class: 'fc-neighbor' });
  const navArea = el('div', { class: 'fc-nav' });

  root.appendChild(filterBar.root);
  root.appendChild(el('div', { class: 'fc-topline' }, [counterEl]));
  root.appendChild(cardArea);
  root.appendChild(neighborArea);
  root.appendChild(navArea);

  /* --- Deck building -------------------------------------------------------- */
  function entryMatchesStatus(entry, status) {
    if (status === 'ALL') return true;
    const record = srsMap.get(entry.i);
    if (status === 'new') return !record || record.state === 'new';
    if (status === 'learning') return record && (record.state === 'learning' || record.state === 'relearning');
    if (status === 'review') return record && record.state === 'review';
    if (status === 'bookmarked') return bookmarkIds.has(entry.i);
    if (status === 'wrong') return wrongIds.has(entry.i);
    return true;
  }

  function buildDeck() {
    const values = filterBar.getValues();
    let entries = loader.getIndexEntries();

    if (values.subject !== 'ALL') {
      entries = entries.filter((e) => Array.isArray(e.s) && e.s.includes(values.subject));
    }
    if (values.ataChapter !== 'ALL') {
      entries = entries.filter((e) => (e.a || '') === values.ataChapter);
    }
    if (values.type !== 'ALL') {
      entries = entries.filter((e) => (e.y || '') === values.type);
    }
    if (values.tier !== 'ALL') {
      entries = entries.filter((e) => (e.r || '') === values.tier);
    }
    if (values.studyStatus !== 'ALL') {
      entries = entries.filter((e) => entryMatchesStatus(e, values.studyStatus));
    }

    deck = shuffleOn ? shuffle(entries) : entries.slice();
    cursor = 0;
    flipped = false;
    recordCache.clear();
    renderCard();
  }

  /* --- Card rendering ------------------------------------------------------- */
  async function getRecord(entry) {
    const cached = recordCache.get(entry.i);
    if (cached) return cached;
    const record = await loader.getWordById(entry.i);
    if (record) recordCache.set(entry.i, record);
    return record;
  }

  function prefetchNearby() {
    const upcoming = deck
      .slice(cursor + 1, cursor + 1 + PREFETCH_COUNT)
      .filter((e) => !recordCache.has(e.i))
      .map((e) => e.i);
    if (!upcoming.length) return;
    loader
      .getWordsByIds(upcoming)
      .then((records) => {
        for (const record of records || []) {
          if (record && record.id) recordCache.set(String(record.id), record);
        }
      })
      .catch(() => {
        /* prefetch is best-effort */
      });
  }

  function renderCard() {
    cardArea.replaceChildren();
    neighborArea.replaceChildren();
    navArea.replaceChildren();

    if (!deck.length) {
      cardArea.appendChild(
        emptyState('🔍', '조건에 맞는 단어가 없습니다.', '필터를 조정하거나 셔플을 해제해 보세요.')
      );
      counterEl.textContent = '0 / 0';
      return;
    }

    const entry = deck[cursor];
    counterEl.textContent = `${fmt(cursor + 1)} / ${fmt(deck.length)}`;

    const card = el('div', {
      class: 'fc-card',
      role: 'button',
      tabindex: '0',
      'aria-label': `플래시카드 ${cursor + 1} / ${deck.length}. 클릭 또는 Space로 뒤집기`,
      onclick: () => flipCard(),
      onkeydown: (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          flipCard();
        }
      },
    });

    card.appendChild(renderFront(entry));
    if (flipped) {
      card.classList.add('is-flipped');
      renderBackInto(card, entry);
    }

    cardArea.appendChild(card);
    renderNeighborBar();
    renderNav();
    if (flipped) prefetchNearby();
  }

  /**
   * ← 이전 단어 / 다음 단어 → strip under the flashcard. Clicking either
   * side navigates exactly like the ←/→ keys; the small "상세" buttons peek
   * at the full record in the modal without moving.
   */
  function renderNeighborBar() {
    const prevEntry = cursor > 0 ? deck[cursor - 1] : null;
    const nextEntry = cursor + 1 < deck.length ? deck[cursor + 1] : null;

    const prev = prevEntry
      ? {
          term: prevEntry.t || '',
          sub: prevEntry.k || '',
          actionLabel: '상세',
          onAction: () => showWordDetail(ctx, prevEntry.i),
          onClick: () => move(-1),
        }
      : null;

    const next = nextEntry
      ? {
          term: nextEntry.t || '',
          badge: ataBadge(nextEntry.a),
          hint: '클릭해 다음 카드로',
          actionLabel: '상세',
          onAction: () => showWordDetail(ctx, nextEntry.i),
          onClick: () => move(1),
        }
      : null;

    neighborArea.replaceChildren(
      createNeighborBar({
        prevLabel: '이전 단어',
        nextLabel: '다음 단어',
        prev,
        next,
      })
    );
  }

  function renderFront(entry) {
    const front = el('div', { class: 'fc-card__face fc-card__front' });

    const star = el('button', {
      class: `btn btn--ghost btn--icon fc-star ${bookmarkIds.has(entry.i) ? 'is-on' : ''}`,
      type: 'button',
      'aria-label': bookmarkIds.has(entry.i) ? '북마크 해제' : '북마크',
      text: bookmarkIds.has(entry.i) ? '★' : '☆',
      onclick: async (event) => {
        event.stopPropagation();
        try {
          const on = await store.toggleBookmark(entry.i);
          if (on) bookmarkIds.add(entry.i);
          else bookmarkIds.delete(entry.i);
          star.textContent = on ? '★' : '☆';
          star.classList.toggle('is-on', on);
          star.setAttribute('aria-label', on ? '북마크 해제' : '북마크');
        } catch (err) {
          ctx.toast(`북마크 실패: ${err.message}`, 'danger');
        }
      },
    });
    // The onclick above already stops propagation; keep the star from flipping.

    front.appendChild(
      el('div', { class: 'fc-card__top' }, [wordBadges(entry), star])
    );
    front.appendChild(el('div', { class: 'fc-card__term', text: entry.t || '' }));
    if (entry.y === 'acronym' && entry.x) {
      front.appendChild(el('div', { class: 'fc-card__term-sub u-subtle', text: entry.x }));
    }
    front.appendChild(
      el('div', { class: 'fc-card__hint u-subtle', text: '클릭하거나 Space 키로 뒤집기' })
    );
    if (wrongIds.has(entry.i)) {
      front.appendChild(el('div', { class: 'u-row' }, [badge('오답 노트', 'badge--danger')]));
    }
    return front;
  }

  async function renderBackInto(card, entry) {
    // Remove any stale back face.
    const old = card.querySelector('.fc-card__back');
    if (old) old.remove();

    const back = el('div', { class: 'fc-card__face fc-card__back' });
    back.appendChild(
      el('div', { class: 'fc-card__top' }, [
        wordBadges(entry),
        el('span', { class: 'u-subtle', text: entry.t || '' }),
      ])
    );

    const loading = el('div', { class: 'u-row' }, [
      el('span', { class: 'spinner' }),
      el('span', { class: 'u-subtle', text: '상세 정보를 불러오는 중…' }),
    ]);
    back.appendChild(loading);
    card.appendChild(back);

    const record = await getRecord(entry);
    // The card may have moved on while we were loading.
    if (!card.isConnected || deck[cursor] !== entry) return;
    loading.remove();

    back.appendChild(wordDetailBody(record || entry));

    /* Quick SRS rating on the back. */
    const currentRecord = srsMap.get(entry.i) || null;
    const previews = srs.previewIntervals(currentRecord);
    const rateRow = el('div', { class: 'fc-rate-row' });
    rateRow.appendChild(el('span', { class: 'u-subtle', text: '빠른 SRS 평가' }));
    const buttons = el('div', { class: 'u-row' });
    for (const rating of srs.RATING_ORDER) {
      const label = srs.RATING_LABELS[rating];
      const preview = previews[srs.RATING_KEYS[rating]];
      const btn = el('button', {
        class: `btn btn--sm fc-rate-btn fc-rate-btn--${label.tone}`,
        type: 'button',
        text: `${label.ko} ${preview.label}`,
        onclick: async (event) => {
          event.stopPropagation();
          await quickRate(entry, rating, buttons);
        },
      });
      buttons.appendChild(btn);
    }
    rateRow.appendChild(buttons);
    back.appendChild(rateRow);
  }

  async function quickRate(entry, rating, buttons) {
    try {
      /* A brand-new word has no record yet — createCard(wordId) seeds one so
         applyRating() never falls back to the engine's '__pending__' placeholder. */
      const current = srsMap.get(entry.i) || srs.createCard(entry.i);
      const isNew = current.state === 'new';
      const next = srs.applyRating(current, rating);
      await store.saveSrs(next);
      await store.bumpDailyStats(store.todayKey(), {
        reviewed: 1,
        learned: isNew && next.state !== 'new' ? 1 : 0,
      });
      srsMap.set(entry.i, next);
      if (typeof ctx.refreshBadge === 'function') ctx.refreshBadge();

      for (const btn of buttons.querySelectorAll('button')) btn.disabled = true;
      ctx.toast(`${entry.t}: ${srs.RATING_LABELS[rating].ko} — 다음 복습 ${srs.previewIntervals(next)[srs.RATING_KEYS[rating]].label} 후`, 'success');
    } catch (err) {
      ctx.toast(`평가 저장 실패: ${err.message}`, 'danger');
    }
  }

  /* --- Navigation ----------------------------------------------------------- */
  function flipCard() {
    if (!deck.length) return;
    flipped = !flipped;
    renderCard();
  }

  function move(delta) {
    if (!deck.length) return;
    cursor = (cursor + delta + deck.length) % deck.length;
    flipped = false;
    renderCard();
  }

  function renderNav() {
    if (!deck.length) return;
    const prevBtn = el('button', { class: 'btn', type: 'button', text: '← 이전' });
    const flipBtn = el('button', {
      class: 'btn btn--primary',
      type: 'button',
      text: flipped ? '면 뒤집기 (앞면)' : '면 뒤집기 (뒷면)',
    });
    const nextBtn = el('button', { class: 'btn', type: 'button', text: '다음 →' });
    tap(prevBtn, () => move(-1));
    tap(flipBtn, () => flipCard());
    tap(nextBtn, () => move(1));
    navArea.append(prevBtn, flipBtn, nextBtn);
  }

  /* --- Keyboard ------------------------------------------------------------- */
  root.tabIndex = -1;
  onKey(root, (event) => {
    switch (event.key) {
      case ' ':
      case 'Enter':
        if (event.target && (event.target.tagName === 'BUTTON' || event.target.tagName === 'A')) return;
        event.preventDefault();
        flipCard();
        break;
      case 'ArrowLeft':
        event.preventDefault();
        move(-1);
        break;
      case 'ArrowRight':
        event.preventDefault();
        move(1);
        break;
      case 'b':
      case 'B': {
        if (!deck.length) return;
        const entry = deck[cursor];
        store
          .toggleBookmark(entry.i)
          .then((on) => {
            if (on) bookmarkIds.add(entry.i);
            else bookmarkIds.delete(entry.i);
            ctx.toast(on ? '북마크했습니다.' : '북마크를 해제했습니다.', 'info');
            renderCard();
          })
          .catch((err) => ctx.toast(`북마크 실패: ${err.message}`, 'danger'));
        break;
      }
      default:
        break;
    }
  });

  root.focus({ preventScroll: true });
  buildDeck();
}