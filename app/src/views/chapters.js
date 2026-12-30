/* ==========================================================================
   A&P Vocab — ATA Chapters View (#/chapters) + Subject Hubs
   ---------------------------------------------------------------------------
   Two clearly separated experiences share this route:

   · `#/chapters` — ONLY the 47 ATA chapter cards (no subject summary block).
     A quick chapter search filters the grid; clicking a chapter card opens
     #/search?ata=ATA%20XX (chapter quick-study banner).
   · `#/chapters?subject=General|Airframe|Powerplant` — a dedicated Subject
     Hub containing ONLY the content, ATA chapters and words of that exact
     subject: a single-subject progress + quick-study card and a 2-tab
     switcher (ATA 챕터 / 단어 목록), each strictly scoped to the subject.
   ========================================================================== */

import * as store from '../db/store.js';
import * as loader from '../data/loader.js';
import { createSearchEngine } from '../engine/search.js';
import { consumeRoutePreset } from '../router.js';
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
  showWordDetail,
} from './shared.js';

const SUBJECT_ORDER = ['General', 'Airframe', 'Powerplant'];

/* Fallbacks when taxonomy.json carries no handbook for a subject. */
const FALLBACK_HANDBOOK = Object.freeze({
  General: 'FAA-H-8083-30B',
  Airframe: 'FAA-H-8083-31B',
  Powerplant: 'FAA-H-8083-32B',
});

const WORD_PAGE_SIZE = 50;

/* The search engine is expensive to build (~10k rows); keep one per index
   reference (same pattern as views/search.js) and build it lazily so the
   Subject Hub paints its chapters tab instantly. */
let cachedEngine = null;
let cachedIndexRef = null;

function getEngine() {
  const entries = loader.getIndexEntries();
  if (cachedEngine && cachedIndexRef === entries) return cachedEngine;
  cachedEngine = createSearchEngine(entries);
  cachedIndexRef = entries;
  return cachedEngine;
}

export async function renderChapters(root, ctx) {
  /* Preset from the drawer shortcuts (`#/chapters?subject=Airframe`) or a
     deep link — the hash query survives navigation AND page reloads. */
  const preset = consumeRoutePreset(ctx, 'chapters');
  const subject =
    preset && SUBJECT_ORDER.includes(preset.subject) ? preset.subject : null;

  const state = loader.getState();
  if (!state.available) {
    const banner = dataBanner(ctx);
    if (banner) root.appendChild(banner);
    if (state.status !== loader.STATUS.LOADING && state.status !== loader.STATUS.IDLE) {
      root.appendChild(
        emptyState('📂', '표시할 챕터 데이터가 없습니다.', '데이터가 병합되면 ATA 챕터가 채워집니다.')
      );
    }
    return;
  }

  if (subject) await renderSubjectHub(root, ctx, subject);
  else renderAtaChapters(root, ctx);
}

/* --------------------------------------------------------------------------
   `#/chapters` — ALL 47 ATA chapters, nothing else
   -------------------------------------------------------------------------- */

async function renderAtaChapters(root, ctx) {
  root.appendChild(
    head('ATA 챕터', '원하는 ATA 챕터를 눌러 해당 챕터 단어만 집중 학습하세요.')
  );

  const state = loader.getState();
  const chapters = loader.getTaxonomy().chapters || [];
  const totalsByAta = state.stats?.byAta || {};
  const entries = loader.getIndexEntries();

  /* Studied counts per ATA chapter need the SRS map — one cheap pass. */
  let srsMap = new Map();
  try {
    srsMap = await store.getAllSrs();
  } catch (_) {
    srsMap = new Map();
  }
  const studiedByAta = {};
  for (const entry of entries) {
    if (!srsMap.has(entry.i)) continue;
    const code = entry.a || '';
    if (code) studiedByAta[code] = (studiedByAta[code] || 0) + 1;
  }

  /* --- Quick chapter search -------------------------------------------------- */
  let query = '';
  const chapterGrid = el('div', { class: 'ata-chapter-grid' });
  const gridCount = el('span', { class: 'u-subtle', text: '' });

  const searchInput = el('input', {
    class: 'input chapters-search',
    type: 'search',
    placeholder: '챕터 검색 (예: 유압, 엔진, ATA 72)',
    'aria-label': '챕터 검색',
  });
  searchInput.addEventListener('input', () => {
    query = searchInput.value;
    renderGrid();
  });

  root.appendChild(el('div', { class: 'chapters-filter' }, [searchInput]));

  /* --- Chapter grid ---------------------------------------------------------- */
  function chapterMatchesQuery(chapter, q) {
    if (!q) return true;
    const needle = q.trim().toLowerCase();
    if (!needle) return true;
    const code = (chapter.code || '').toLowerCase();
    const digits = needle.replace(/\D/g, '');
    const codeDigits = code.replace(/\D/g, '');
    if (digits && codeDigits === digits) return true;
    if (code.includes(needle)) return true;
    if ((chapter.nameKo || '').toLowerCase().includes(needle)) return true;
    if ((chapter.nameEn || '').toLowerCase().includes(needle)) return true;
    return false;
  }

  function renderGrid() {
    const visible = chapters
      .filter((c) => chapterMatchesQuery(c, query))
      .sort((a, b) => String(a.code).localeCompare(String(b.code), 'en', { numeric: true }));

    gridCount.textContent = visible.length
      ? `${visible.length}개 챕터`
      : '조건에 맞는 챕터가 없습니다.';

    if (!visible.length) {
      chapterGrid.replaceChildren(
        emptyState('🔍', '일치하는 챕터가 없습니다.', '다른 키워드를 시도해 보세요.')
      );
      return;
    }

    const cards = visible.map((chapter) => {
      const code = chapter.code;
      const total = totalsByAta[code] || 0;
      const studied = studiedByAta[code] || 0;
      const pct = total > 0 ? Math.round((studied / total) * 100) : 0;
      const subject = chapter.primarySubject
        ? SUBJECT_LABELS[chapter.primarySubject] || chapter.primarySubject
        : '';

      return el('button', {
        class: 'ata-chapter-card',
        type: 'button',
        title: `${code} ${chapter.nameEn || ''}`.trim(),
        'aria-label': `${code} ${chapter.nameKo || chapter.nameEn || ''} — 학습 ${studied} / ${total}, 클릭하면 해당 단어 검색`,
        onclick: () => ctx.router.navigate('search', { preset: { ataChapter: code } }),
      }, [
        el('div', { class: 'ata-chapter-card__top' }, [
          el('span', { class: 'ata-chapter-card__code u-mono', text: code }),
          subject ? badge(subject, 'badge--outline') : null,
        ]),
        el('span', { class: 'ata-chapter-card__name', text: chapter.nameKo || chapter.nameEn || '' }),
        chapter.nameKo && chapter.nameEn
          ? el('span', { class: 'ata-chapter-card__name-en u-subtle', text: chapter.nameEn })
          : null,
        el('div', { class: 'ata-chapter-card__meta' }, [
          el('span', { text: `학습 ${fmt(studied)} / ${fmt(total)}` }),
          el('span', { class: 'ata-chapter-card__pct', text: total > 0 ? `${pct}%` : '' }),
        ]),
        el('div', { class: 'progress progress--slim' }, [
          el('div', { class: 'progress__bar', style: `width:${pct}%` }),
        ]),
      ]);
    });

    chapterGrid.replaceChildren(...cards);
  }

  root.appendChild(
    el('div', { class: 'card chapters-card' }, [
      el('div', { class: 'card__head' }, [
        el('span', { class: 'card__title', text: `ATA 챕터 ${chapters.length}개` }),
        gridCount,
      ]),
      el('div', { class: 'card__body' }, [chapterGrid]),
    ])
  );

  renderGrid();
}

/* --------------------------------------------------------------------------
   `#/chapters?subject=X` — dedicated Subject Hub (single-subject only)
   --------------------------------------------------------------------------
   Every number on this page is computed from `subjectEntries` — entries that
   carry this exact subject tag — so zero data from the other two subjects can
   leak into the view.
   -------------------------------------------------------------------------- */

async function renderSubjectHub(root, ctx, subject) {
  const ko = SUBJECT_LABELS[subject] || subject;
  const taxonomy = loader.getTaxonomy();
  const meta = (taxonomy.subjects || []).find((s) => s && s.id === subject) || {};
  const title = meta.koName || `${ko} (${subject})`;
  const handbook = meta.handbook || FALLBACK_HANDBOOK[subject] || '';

  const entries = loader.getIndexEntries();
  const chapters = taxonomy.chapters || [];

  /* Strict subject scoping. */
  const subjectEntries = entries.filter(
    (e) => Array.isArray(e.s) && e.s.includes(subject)
  );
  const subjectTotal = subjectEntries.length;

  /* Studied counts (SRS) for this subject only — overall and per ATA chapter. */
  let srsMap = new Map();
  try {
    srsMap = await store.getAllSrs();
  } catch (_) {
    srsMap = new Map();
  }
  let studiedTotal = 0;
  const totalByAta = {};
  const studiedByAta = {};
  for (const entry of subjectEntries) {
    const studied = srsMap.has(entry.i);
    if (studied) studiedTotal++;
    const code = entry.a || '';
    if (!code) continue;
    totalByAta[code] = (totalByAta[code] || 0) + 1;
    if (studied) studiedByAta[code] = (studiedByAta[code] || 0) + 1;
  }

  /* Only ATA chapters that actually contain words of THIS subject. */
  const subjectChapters = chapters
    .filter((c) => (totalByAta[c.code] || 0) > 0)
    .sort((a, b) => String(a.code).localeCompare(String(b.code), 'en', { numeric: true }));

  root.appendChild(head(title, `${handbook} · ${fmt(subjectTotal)}단어`));

  /* --- Single-subject progress + quick study -------------------------------- */
  const percent = subjectTotal > 0 ? Math.round((studiedTotal / subjectTotal) * 100) : 0;

  const launchBtn = (emoji, label, routeId) =>
    el('button', {
      class: 'btn btn--sm subject-progress-card__btn',
      type: 'button',
      text: `${emoji} ${label}`,
      onclick: () => ctx.router.navigate(routeId, { preset: { subject } }),
    });

  root.appendChild(
    el('div', { class: 'card subject-progress-card' }, [
      el('div', { class: 'card__head' }, [
        el('span', { class: 'card__title', text: `${ko} 학습 진행` }),
        el('span', {
          class: 'u-subtle',
          text: `학습 ${fmt(studiedTotal)} / ${fmt(subjectTotal)} · ${percent}%`,
        }),
      ]),
      el('div', { class: 'card__body u-stack' }, [
        el('div', { class: 'progress' }, [
          el('div', { class: 'progress__bar', style: `width:${percent}%` }),
        ]),
        el('div', { class: 'u-row subject-progress-card__actions' }, [
          launchBtn('🃏', `${ko} 플래시카드`, 'flashcards'),
          launchBtn('⏰', `${ko} SRS 복습`, 'srs'),
          launchBtn('❓', `${ko} 퀴즈`, 'quiz'),
        ]),
      ]),
    ])
  );

  /* --- 2-tab switcher: ATA 챕터 | 단어 목록 ---------------------------------- */
  let activeTab = 'chapters';
  const tabButtons = new Map();

  const chaptersPanel = el('div', { class: 'subject-tab-panel', role: 'tabpanel' });
  const wordsPanel = el('div', { class: 'subject-tab-panel u-hidden', role: 'tabpanel' });

  function setTab(id) {
    if (activeTab === id) return;
    activeTab = id;
    for (const [tabId, btn] of tabButtons) {
      const on = tabId === id;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', String(on));
    }
    chaptersPanel.classList.toggle('u-hidden', id !== 'chapters');
    wordsPanel.classList.toggle('u-hidden', id !== 'words');
    if (id === 'words') renderWordsTab();
  }

  function makeTab(id, label) {
    const btn = el('button', {
      class: `subject-tab ${activeTab === id ? 'is-active' : ''}`,
      type: 'button',
      role: 'tab',
      text: label,
      'aria-selected': String(activeTab === id),
      onclick: () => setTab(id),
    });
    tabButtons.set(id, btn);
    return btn;
  }

  root.appendChild(
    el('div', { class: 'subject-tabs', role: 'tablist', 'aria-label': `${ko} 콘텐츠` }, [
      makeTab('chapters', `📂 ${ko} ATA 챕터 (${subjectChapters.length}개)`),
      makeTab('words', `📖 ${ko} 단어 (${fmt(subjectTotal)}개)`),
    ])
  );
  root.appendChild(chaptersPanel);
  root.appendChild(wordsPanel);

  /* --- Tab 1: this subject's ATA chapters (exact subject counts) ------------- */
  const chapterGrid = el('div', { class: 'ata-chapter-grid' });
  chaptersPanel.appendChild(
    el('div', { class: 'card chapters-card' }, [
      el('div', { class: 'card__head' }, [
        el('span', { class: 'card__title', text: `${ko} ATA 챕터 ${subjectChapters.length}개` }),
        el('span', { class: 'u-subtle', text: `총 ${fmt(subjectTotal)}단어` }),
      ]),
      el('div', { class: 'card__body' }, [chapterGrid]),
    ])
  );

  chapterGrid.replaceChildren(
    ...subjectChapters.map((chapter) => {
      const code = chapter.code;
      const total = totalByAta[code] || 0;
      const studied = studiedByAta[code] || 0;
      const pct = total > 0 ? Math.round((studied / total) * 100) : 0;

      return el('button', {
        class: 'ata-chapter-card',
        type: 'button',
        title: `${code} ${chapter.nameEn || ''}`.trim(),
        'aria-label': `${code} ${chapter.nameKo || chapter.nameEn || ''} — ${ko} 단어 학습 ${studied} / ${total}, 클릭하면 해당 단어 검색`,
        onclick: () =>
          ctx.router.navigate('search', { preset: { subject, ataChapter: code } }),
      }, [
        el('div', { class: 'ata-chapter-card__top' }, [
          el('span', { class: 'ata-chapter-card__code u-mono', text: code }),
          badge(`${fmt(total)}단어`, 'badge--outline'),
        ]),
        el('span', { class: 'ata-chapter-card__name', text: chapter.nameKo || chapter.nameEn || '' }),
        chapter.nameKo && chapter.nameEn
          ? el('span', { class: 'ata-chapter-card__name-en u-subtle', text: chapter.nameEn })
          : null,
        el('div', { class: 'ata-chapter-card__meta' }, [
          el('span', { text: `학습 ${fmt(studied)} / ${fmt(total)}` }),
          el('span', { class: 'ata-chapter-card__pct', text: total > 0 ? `${pct}%` : '' }),
        ]),
        el('div', { class: 'progress progress--slim' }, [
          el('div', { class: 'progress__bar', style: `width:${pct}%` }),
        ]),
      ]);
    })
  );

  /* --- Tab 2: inline word list strictly scoped to this subject ---------------
     Built lazily — the engine takes a few ms over 10k entries and the
     chapters tab is the default. */
  let wordsBuilt = false;

  function renderWordsTab() {
    if (wordsBuilt) return;
    wordsBuilt = true;

    const engine = getEngine();
    let query = '';
    let offset = 0;
    let rows = [];
    let debounceTimer = null;

    const info = el('span', { class: 'u-subtle search-info', text: '' });

    const input = el('input', {
      class: 'input search-input subject-words__input',
      type: 'search',
      placeholder: `${ko} 단어 검색 — 예: Hydraulic, 유압`,
      'aria-label': `${ko} 단어 검색`,
    });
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

    const listWrap = el('div', { class: 'search-results' });
    const moreWrap = el('div', { class: 'u-center search-more' });

    input.addEventListener('input', () => {
      query = input.value;
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => runSearch({ reset: true }), 140);
    });

    function renderWordRow(entry, index) {
      return el('button', {
        class: 'search-row',
        type: 'button',
        onclick: () =>
          showWordDetail(ctx, entry.i, {
            /* Hand the modal the visible list so ←/→ can walk it. */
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
        el('div', { class: 'badge-row' }, [
          badge(ko, 'badge--outline'),
          ataBadge(entry.a),
          typeBadge(entry.y),
          tierBadge(entry.r),
        ]),
      ]);
    }

    function runSearch({ reset = false } = {}) {
      if (reset) offset = 0;

      const result = engine.search({
        query,
        subject,
        offset,
        limit: WORD_PAGE_SIZE,
      });

      rows = reset ? result.items : rows.concat(result.items);
      offset += result.items.length;

      info.textContent = result.total
        ? `총 ${fmt(result.total)}개 검색됨 · ${result.tookMs}ms`
        : '검색 결과 없음';

      if (!rows.length) {
        listWrap.replaceChildren(
          emptyState('🔍', '일치하는 단어가 없습니다.', '다른 키워드를 시도해 보세요.')
        );
        moreWrap.replaceChildren();
        return;
      }

      const list = el('div', { class: 'search-list' });
      rows.forEach(({ entry }, index) => list.appendChild(renderWordRow(entry, index)));
      listWrap.replaceChildren(list);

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

    wordsPanel.replaceChildren(
      el('div', { class: 'search-wrap' }, [input, clearBtn]),
      info,
      listWrap,
      moreWrap
    );
    runSearch({ reset: true });
  }
}