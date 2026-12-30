/* ==========================================================================
   A&P Vocab — ATA Chapters View (#/chapters)
   ---------------------------------------------------------------------------
   Dedicated home for the subject progress breakdown (General / Airframe /
   Powerplant) and all 47 ATA chapter cards — moved off the Home screen in the
   UX redesign. Subject chips + chapter search filter the grid; clicking a
   chapter card opens #/search?ata=ATA%20XX (chapter quick-study banner with
   Flashcards / SRS / Quiz shortcuts).
   ========================================================================== */

import * as store from '../db/store.js';
import * as loader from '../data/loader.js';
import { consumeRoutePreset } from '../router.js';
import {
  el,
  fmt,
  head,
  dataBanner,
  emptyState,
  badge,
  SUBJECT_LABELS,
} from './shared.js';

const SUBJECT_ORDER = ['General', 'Airframe', 'Powerplant'];

export async function renderChapters(root, ctx) {
  /* Optional preset from the drawer shortcuts (`#/chapters?subject=Airframe`). */
  const preset = consumeRoutePreset(ctx, 'chapters');

  root.appendChild(
    head('ATA 챕터 · 과목별 학습', '원하는 과목이나 ATA 챕터를 눌러 해당 단어만 집중 학습하세요.')
  );

  const banner = dataBanner(ctx);
  if (banner) root.appendChild(banner);

  const state = loader.getState();
  if (!state.available) {
    if (state.status !== loader.STATUS.LOADING && state.status !== loader.STATUS.IDLE) {
      root.appendChild(
        emptyState('📂', '표시할 챕터 데이터가 없습니다.', '데이터가 병합되면 ATA 챕터가 채워집니다.')
      );
    }
    return;
  }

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

  /* --- Subject progress summary card (moved from Home) ----------------------- */
  const studiedBySubject = {};
  for (const entry of entries) {
    if (!srsMap.has(entry.i)) continue;
    const subjects = Array.isArray(entry.s) ? entry.s : [];
    for (const s of subjects) studiedBySubject[s] = (studiedBySubject[s] || 0) + 1;
  }
  const totalsBySubject = state.stats?.bySubject || {};

  const subjectRows = el('div', { class: 'subject-rows' });
  for (const subject of SUBJECT_ORDER) {
    const subjectTotal = totalsBySubject[subject] || 0;
    if (subjectTotal === 0 && !studiedBySubject[subject]) continue;
    const studied = studiedBySubject[subject] || 0;
    const percent = subjectTotal > 0 ? Math.round((studied / subjectTotal) * 100) : 0;

    subjectRows.appendChild(
      el('div', { class: 'subject-row' }, [
        el('div', { class: 'subject-row__head' }, [
          el('span', { class: 'subject-row__name', text: `${SUBJECT_LABELS[subject]} (${subject})` }),
          el('span', { class: 'u-subtle', text: `${fmt(studied)} / ${fmt(subjectTotal)} · ${percent}%` }),
        ]),
        el('div', { class: 'progress' }, [
          el('div', { class: 'progress__bar', style: `width:${percent}%` }),
        ]),
        el('div', { class: 'u-row subject-row__actions' }, [
          el('button', {
            class: 'btn btn--sm',
            type: 'button',
            text: '플래시카드',
            onclick: () => ctx.router.navigate('flashcards', { preset: { subject } }),
          }),
          el('button', {
            class: 'btn btn--sm btn--ghost',
            type: 'button',
            text: '검색',
            onclick: () => ctx.router.navigate('search', { preset: { subject } }),
          }),
        ]),
      ])
    );
  }

  root.appendChild(
    el('div', { class: 'card' }, [
      el('div', { class: 'card__head' }, [
        el('span', { class: 'card__title', text: '과목별 진행' }),
        el('span', { class: 'u-subtle', text: '학습한 단어 수 / 전체' }),
      ]),
      el('div', { class: 'card__body' }, [
        subjectRows.children.length
          ? subjectRows
          : el('div', { class: 'u-subtle', text: '아직 학습 기록이 없습니다.' }),
      ]),
    ])
  );

  /* --- Filter bar: subject chips + chapter search ------------------------------ */
  let activeSubject =
    preset && preset.subject && SUBJECT_ORDER.includes(preset.subject)
      ? preset.subject
      : 'ALL';
  let query = '';

  const chapterGrid = el('div', { class: 'ata-chapter-grid' });
  const gridCount = el('span', { class: 'u-subtle', text: '' });

  const chips = el('div', { class: 'chips chapters-chips' });
  const chipButtons = new Map();
  const chipDefs = [
    { value: 'ALL', label: `전체 (${chapters.length})` },
    ...SUBJECT_ORDER.map((s) => ({ value: s, label: SUBJECT_LABELS[s] || s })),
  ];
  for (const def of chipDefs) {
    const btn = el('button', {
      class: `chip-btn ${activeSubject === def.value ? 'is-active' : ''}`,
      type: 'button',
      text: def.label,
      onclick: () => {
        activeSubject = def.value;
        for (const [s, b] of chipButtons) b.classList.toggle('is-active', s === def.value);
        renderGrid();
      },
    });
    chipButtons.set(def.value, btn);
    chips.appendChild(btn);
  }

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

  root.appendChild(
    el('div', { class: 'chapters-filter' }, [chips, searchInput])
  );

  /* --- Chapter grid ------------------------------------------------------------- */
  function chapterMatchesSubject(chapter, subject) {
    if (subject === 'ALL') return true;
    /* primarySubject is the taxonomy's canonical subject for the chapter; some
       chapters also carry words from other subjects, so fall back to the word
       index when the taxonomy field is missing. */
    if (chapter.primarySubject) return chapter.primarySubject === subject;
    return entries.some((entry) => entry.a === chapter.code && (entry.s || []).includes(subject));
  }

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
      .filter((c) => chapterMatchesSubject(c, activeSubject))
      .filter((c) => chapterMatchesQuery(c, query))
      .sort((a, b) => String(a.code).localeCompare(String(b.code), 'en', { numeric: true }));

    gridCount.textContent = visible.length
      ? `${visible.length}개 챕터`
      : '조건에 맞는 챕터가 없습니다.';

    if (!visible.length) {
      chapterGrid.replaceChildren(
        emptyState('🔍', '일치하는 챕터가 없습니다.', '다른 키워드나 과목을 시도해 보세요.')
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