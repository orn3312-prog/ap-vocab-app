/* ==========================================================================
   A&P Vocab — Search / Dictionary View (#/search)
   ---------------------------------------------------------------------------
   10,000-word instant search over the cached search engine, subject chips +
   ATA/type/tier/study-status filters, 50-row pagination with "더 보기" and a
   full word-detail modal per row.
   ========================================================================== */

import * as store from '../db/store.js';
import * as loader from '../data/loader.js';
import { createSearchEngine, SUBJECTS } from '../engine/search.js';
import {
  el,
  fmt,
  head,
  dataBanner,
  emptyState,
  badge,
  ataBadge,
  typeBadge,
  tierBadge,
  SUBJECT_LABELS,
  createFilterBar,
  showWordDetail,
} from './shared.js';

const PAGE_SIZE = 50;

/* The engine is expensive to build (~10k rows); keep one per index version. */
let cachedEngine = null;
let cachedIndexRef = null;

function getEngine() {
  const entries = loader.getIndexEntries();
  if (cachedEngine && cachedIndexRef === entries) return cachedEngine;
  cachedEngine = createSearchEngine(entries);
  cachedIndexRef = entries;
  return cachedEngine;
}

export async function renderSearch(root, ctx) {
  const preset = ctx.nextPreset && ctx.nextPreset.routeId === 'search' ? ctx.nextPreset.preset : null;
  ctx.nextPreset = null;

  root.appendChild(head('검색 · 사전', '영단어 · 약어 전체표현 · 우리말 뜻 · ATA 코드를 즉시 검색하세요.'));

  const banner = dataBanner(ctx);
  if (banner) root.appendChild(banner);

  if (!loader.isAvailable()) {
    if (loader.getState().status !== loader.STATUS.LOADING) {
      root.appendChild(emptyState('🔎', '검색할 단어가 없습니다.', '데이터가 준비되면 사전 검색이 활성화됩니다.'));
    }
    return;
  }

  const engine = getEngine();

  /* --- Study-status context ------------------------------------------------ */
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

  /* --- Result state ---------------------------------------------------------- */
  let query = '';
  let offset = 0;
  let rows = [];
  let lastResult = null;
  let debounceTimer = null;

  const resultInfo = el('span', { class: 'u-subtle search-info', text: '' });

  const input = el('input', {
    class: 'input search-input',
    type: 'search',
    placeholder: '단어 검색 — 예: Hydraulic, AIL, 유압, ATA 29',
    'aria-label': '단어 검색',
    value: (preset && preset.query) || '',
  });
  query = input.value;

  const clearBtn = el('button', {
    class: 'btn btn--ghost btn--icon search-clear',
    type: 'button',
    'aria-label': '검색어 지우기',
    html: '&#10005;',
    onclick: () => {
      input.value = '';
      query = '';
      runSearch({ reset: true });
      input.focus();
    },
  });

  const searchWrap = el('div', { class: 'search-wrap' }, [input, clearBtn]);

  /* Subject chips */
  const chips = el('div', { class: 'chips' });
  let activeSubject = (preset && preset.subject) || 'ALL';
  const chipButtons = new Map();
  for (const subject of SUBJECTS) {
    const label = subject === 'ALL' ? '전체' : SUBJECT_LABELS[subject] || subject;
    const btn = el('button', {
      class: `chip-btn ${activeSubject === subject ? 'is-active' : ''}`,
      type: 'button',
      text: label,
      onclick: () => {
        activeSubject = subject;
        for (const [s, b] of chipButtons) b.classList.toggle('is-active', s === subject);
        runSearch({ reset: true });
      },
    });
    chipButtons.set(subject, btn);
    chips.appendChild(btn);
  }

  const filterBar = createFilterBar({
    initial: {
      ataChapter: (preset && preset.ataChapter) || 'ALL',
      type: (preset && preset.type) || 'ALL',
      tier: (preset && preset.tier) || 'ALL',
      studyStatus: (preset && preset.studyStatus) || 'ALL',
    },
    showSubject: false,
    onChange: async () => {
      const values = filterBar.getValues();
      if (values.studyStatus !== 'ALL') await loadStudyContext();
      runSearch({ reset: true });
    },
  });

  const resultsEl = el('div', { class: 'search-results' });
  const moreWrap = el('div', { class: 'u-center search-more' });

  root.appendChild(searchWrap);
  root.appendChild(resultInfo);
  root.appendChild(chips);
  root.appendChild(filterBar.root);
  root.appendChild(resultsEl);
  root.appendChild(moreWrap);

  /* --- Search runner ------------------------------------------------------------ */
  function runSearch({ reset = false } = {}) {
    if (reset) offset = 0;

    const values = filterBar.getValues();
    const result = engine.search({
      query,
      subject: activeSubject,
      ataChapter: values.ataChapter,
      type: values.type,
      tier: values.tier,
      studyStatus: values.studyStatus,
      bookmarkIds,
      wrongIds,
      srsMap: values.studyStatus !== 'ALL' ? srsMap : null,
      offset,
      limit: PAGE_SIZE,
    });

    lastResult = result;
    rows = reset ? result.items : rows.concat(result.items);
    offset += result.items.length;

    renderResults(result);
  }

  function renderResults(result) {
    resultInfo.textContent = result.total
      ? `총 ${fmt(result.total)}개 검색됨 · ${result.tookMs}ms`
      : '검색 결과 없음';

    if (!rows.length) {
      resultsEl.replaceChildren(
        emptyState('🔍', '일치하는 단어가 없습니다.', '다른 키워드나 필터를 시도해 보세요.')
      );
      moreWrap.replaceChildren();
      return;
    }

    const list = el('div', { class: 'search-list' });
    rows.forEach(({ entry }, index) => {
      list.appendChild(renderRow(entry, index));
    });
    resultsEl.replaceChildren(list);

    moreWrap.replaceChildren();
    if (offset < result.total) {
      moreWrap.appendChild(
        el('button', {
          class: 'btn',
          type: 'button',
          text: `더 보기 (${fmt(offset)} / ${fmt(result.total)})`,
          onclick: () => runSearch({ reset: false }),
        })
      );
    }
  }

  function renderRow(entry, index = -1) {
    const badges = el('div', { class: 'badge-row' }, [
      ...(Array.isArray(entry.s) ? entry.s : []).map((s) =>
        badge(SUBJECT_LABELS[s] || s, 'badge--outline')
      ),
      ataBadge(entry.a),
      typeBadge(entry.y),
      tierBadge(entry.r),
    ]);

    const row = el('button', {
      class: 'search-row',
      type: 'button',
      onclick: () =>
        showWordDetail(ctx, entry.i, {
          /* Hand the modal the visible result list so ←/→ can walk it. */
          entries: rows.map((r) => r.entry),
          index,
        }),
    }, [
      el('div', { class: 'search-row__main' }, [
        el('span', { class: 'search-row__term', text: entry.t || '' }),
        entry.y === 'acronym' && entry.x
          ? el('span', { class: 'search-row__expansion u-subtle', text: entry.x })
          : null,
        entry.k ? el('span', { class: 'search-row__ko', text: entry.k }) : null,
      ]),
      badges,
    ]);
    return row;
  }

  /* --- Input handling ------------------------------------------------------------ */
  input.addEventListener('input', () => {
    query = input.value;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => runSearch({ reset: true }), 140);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      clearTimeout(debounceTimer);
      runSearch({ reset: true });
    }
  });

  /* Initial run. */
  const values = filterBar.getValues();
  if (values.studyStatus !== 'ALL') await loadStudyContext();
  runSearch({ reset: true });
}