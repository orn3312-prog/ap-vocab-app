/* ==========================================================================
   A&P Vocab — Dashboard View (#/dashboard)
   ---------------------------------------------------------------------------
   KPI cards, today's Daily Study Plan card (Day N progress + past-day
   review hand-off + tomorrow's lock), quick-action launch buttons,
   per-subject progress and the ATA chapter breakdown. Everything is wired
   to loader/store, never to stubs.
   ========================================================================== */

import * as store from '../db/store.js';
import * as loader from '../data/loader.js';
import * as dailyPlan from '../engine/dailyPlan.js';
import {
  el,
  fmt,
  head,
  statCard,
  dataBanner,
  emptyState,
  badge,
  SUBJECT_LABELS,
} from './shared.js';

/**
 * Navigates with an optional preset consumed by the target view once.
 * The router stores the preset in its shared store AND encodes URL-friendly
 * keys (`ataChapter`, `subject`, ...) into the hash query string, so the
 * filter survives navigation and page reloads.
 */
export function go(ctx, routeId, preset = null) {
  ctx.router.navigate(routeId, preset ? { preset } : {});
}

export async function renderDashboard(root, ctx) {
  root.appendChild(head('대시보드', '학습 현황과 오늘 할 일을 한눈에 확인하세요.'));

  const banner = dataBanner(ctx);
  if (banner) root.appendChild(banner);

  const state = loader.getState();

  if (!state.available) {
    if (state.status !== loader.STATUS.LOADING && state.status !== loader.STATUS.IDLE) {
      root.appendChild(
        emptyState('🛠️', '표시할 단어 데이터가 없습니다.', '데이터가 병합되면 대시보드가 채워집니다.')
      );
    }
    return;
  }

  const total = state.totalWords || 0;
  let summary = null;
  try {
    summary = await store.getSummaryStats({ now: Date.now(), totalWords: total });
  } catch (err) {
    root.appendChild(
      el('div', { class: 'banner banner--danger', text: `통계를 불러오지 못했습니다: ${err.message}` })
    );
    return;
  }

  /* --- KPI cards ---------------------------------------------------------- */
  const quizToday = summary.today.quizTotal
    ? `${Math.round((summary.today.quizCorrect / summary.today.quizTotal) * 100)}%`
    : '—';

  const grid = el('div', { class: 'stat-grid' });
  grid.append(
    statCard(
      '전체 단어',
      fmt(total),
      `${fmt(summary.untouched)}개 미학습`,
      '',
      {
        onclick: () => go(ctx, 'search'),
        role: 'button',
        tabindex: '0',
        title: '검색 화면으로 이동',
      }
    ),
    statCard(
      '오늘 SRS 복습',
      fmt(summary.due),
      summary.due > 0 ? '클릭하면 바로 복습' : '복습 대기 없음',
      summary.due > 0 ? 'stat--amber' : '',
      {
        onclick: () => go(ctx, 'srs'),
        role: 'button',
        tabindex: '0',
        title: 'SRS 복습으로 이동',
      }
    ),
    statCard(
      '학습 진행',
      `${summary.progressPercent}%`,
      `학습 ${fmt(summary.studied)} · 마스터 ${fmt(summary.mature)}`,
      'stat--accent',
      { title: `오늘 퀴즈 정답률 ${quizToday}` }
    ),
    statCard(
      '연속 학습',
      `${summary.streak}일`,
      summary.streak > 0 ? '불을 꺼뜨리지 마세요!' : '오늘부터 시작해 보세요',
      'stat--success'
    ),
    statCard(
      '오답 노트',
      fmt(summary.wrong),
      summary.wrong > 0 ? '클릭하면 오답 검색' : '오답 없음',
      summary.wrong > 0 ? 'stat--amber' : '',
      {
        onclick: summary.wrong > 0 ? () => go(ctx, 'search', { studyStatus: 'wrong' }) : null,
        role: summary.wrong > 0 ? 'button' : null,
        tabindex: summary.wrong > 0 ? '0' : null,
        title: summary.wrong > 0 ? '오답만 검색' : null,
      }
    )
  );
  root.appendChild(grid);

  /* --- Today's Daily Study Plan card (Day N) -------------------------------- */
  /* Studied counts need the SRS map — loaded once, shared with the plan
     resolution and the subject breakdown below. */
  const srsMap = await store.getAllSrs().catch(() => new Map());
  const todayDate = store.todayKey();
  let planDays = [];
  try {
    planDays = await store.getAllStudyDays();
  } catch (_) {
    planDays = [];
  }
  const planSettings = await store.getAllSettings().catch(() => store.DEFAULT_SETTINGS);
  const planResult = dailyPlan.resolveOrCreateTodayPlan(
    planDays,
    loader.getIndexEntries(),
    srsMap,
    planSettings,
    todayDate
  );
  if (planResult.isNew || planResult.needsAutoRefresh) {
    try {
      await store.saveStudyDay(planResult.day);
    } catch (_) {
      /* storage may be unavailable — the card still renders in-memory */
    }
  }
  /* Merge the freshly resolved today-record back into the list for the strip. */
  const planList = planDays.filter((day) => day && day.date !== planResult.day.date);
  planList.push(planResult.day);
  const accessiblePlanDays = dailyPlan.getAccessibleDays(planList, todayDate);
  const todayPlan = planResult.day;
  const todayPlanTotal = (todayPlan.flashcardWordIds || []).length;
  const todayPlanViewed = (todayPlan.viewedWordIds || []).length;
  const todayPlanPct =
    todayPlanTotal > 0 ? Math.round((todayPlanViewed / todayPlanTotal) * 100) : 0;
  const todayPlanDone = todayPlanTotal > 0 && todayPlanViewed >= todayPlanTotal;

  const planModeLabel =
    todayPlan.mode === 'section'
      ? `과목/ATA 순서 · ${todayPlan.ataChapter && todayPlan.ataChapter !== 'ALL' ? todayPlan.ataChapter : (todayPlan.subject && todayPlan.subject !== 'ALL' ? todayPlan.subject : '전체')}`
      : '랜덤 셔플';

  const planDayChips = el('div', { class: 'day-strip' });
  for (const day of accessiblePlanDays) {
    if (day.dayNumber === todayPlan.dayNumber) continue; // today handled by the CTA
    planDayChips.appendChild(
      el('button', {
        class: 'day-chip',
        type: 'button',
        title: `Day ${day.dayNumber} (${day.date}) 복기`,
        onclick: async () => {
          try {
            await store.setSetting('pendingFlashcardDay', day.dayNumber);
          } catch (_) {
            /* hand-off is best-effort */
          }
          go(ctx, 'flashcards');
        },
      }, [
        el('span', { class: 'day-chip__label', text: `Day ${day.dayNumber} 복기` }),
        el('span', {
          class: 'day-chip__meta',
          text: `${(day.date || '').slice(5).replace('-', '/')} · ${(day.viewedWordIds || []).length}/${(day.flashcardWordIds || []).length}`,
        }),
      ])
    );
  }
  /* Strict future-day lock. */
  planDayChips.appendChild(
    el('span', { class: 'day-chip day-chip--locked', 'aria-disabled': 'true' }, [
      el('span', { class: 'day-chip__label', text: `🔒 Day ${todayPlan.dayNumber + 1}` }),
      el('span', { class: 'day-chip__meta', text: '내일' }),
    ])
  );

  root.appendChild(
    el('div', { class: 'card plan-today-card' }, [
      el('div', { class: 'card__head' }, [
        el('span', { class: 'card__title', text: `오늘의 학습 플랜 · Day ${todayPlan.dayNumber}` }),
        el('span', { class: 'badge badge--accent', text: planModeLabel }),
      ]),
      el('div', { class: 'card__body u-stack' }, [
        el('div', { class: 'u-row u-center' }, [
          el('strong', { text: `플래시카드 ${fmt(todayPlanViewed)} / ${fmt(todayPlanTotal)}` }),
          todayPlan.shortChapterDone
            ? badge('짧은 챕터 완료', 'badge--success')
            : null,
          todayPlanDone ? badge('완료', 'badge--success') : null,
        ]),
        el('div', { class: 'progress' }, [
          el('div', { class: 'progress__bar', style: `width:${todayPlanPct}%` }),
        ]),
        el('div', { class: 'u-row u-center' }, [
          el('button', {
            class: 'btn btn--primary',
            type: 'button',
            text: todayPlanViewed > 0 ? '오늘 플래시카드 이어하기' : '오늘 플래시카드 시작하기',
            onclick: () => go(ctx, 'flashcards'),
          }),
          el('button', {
            class: 'btn',
            type: 'button',
            text: '오늘 SRS 복습',
            onclick: () => go(ctx, 'srs'),
          }),
        ]),
        planDayChips,
      ]),
    ])
  );

  /* --- Quick actions ------------------------------------------------------- */
  const actions = el('div', { class: 'card' }, [
    el('div', { class: 'card__head' }, [
      el('span', { class: 'card__title', text: '빠른 시작' }),
      el('span', { class: 'badge badge--outline', text: summary.today.date }),
    ]),
    el('div', { class: 'card__body u-row' }, [
      el('button', {
        class: 'btn btn--primary',
        type: 'button',
        text: summary.due > 0 ? `오늘의 SRS 복습 시작 (${fmt(summary.due)})` : '오늘의 SRS 복습 시작',
        onclick: () => go(ctx, 'srs'),
      }),
      el('button', {
        class: 'btn',
        type: 'button',
        text: '플래시카드 학습',
        onclick: () => go(ctx, 'flashcards'),
      }),
      el('button', {
        class: 'btn',
        type: 'button',
        text: '퀴즈 풀기',
        onclick: () => go(ctx, 'quiz'),
      }),
      summary.wrong > 0
        ? el('button', {
            class: 'btn btn--amber',
            type: 'button',
            text: `오답 복습 퀴즈 (${fmt(summary.wrong)})`,
            onclick: () => go(ctx, 'quiz', { wrongOnly: true }),
          })
        : null,
      el('button', {
        class: 'btn btn--ghost',
        type: 'button',
        text: '단어 검색',
        onclick: () => go(ctx, 'search'),
      }),
    ]),
  ]);
  root.appendChild(actions);

  /* --- Today's record ------------------------------------------------------ */
  const today = summary.today;
  root.appendChild(
    el('div', { class: 'card' }, [
      el('div', { class: 'card__head' }, [
        el('span', { class: 'card__title', text: '오늘의 기록' }),
        el('span', { class: 'badge badge--outline', text: today.date }),
      ]),
      el('div', { class: 'card__body' }, [
        el('dl', { class: 'kv-list' }, [
          el('dt', { text: '복습한 카드' }),
          el('dd', { text: `${fmt(today.reviewed)}장` }),
          el('dt', { text: '새로 배운 단어' }),
          el('dd', { text: `${fmt(today.learned)}개` }),
          el('dt', { text: '퀴즈 정답' }),
          el('dd', { text: `${fmt(today.quizCorrect)} / ${fmt(today.quizTotal)} (${quizToday})` }),
          el('dt', { text: '마스터한 단어' }),
          el('dd', { text: `${fmt(summary.mature)}개 (21일+ 유지)` }),
        ]),
      ]),
    ])
  );

  /* --- Subject breakdown ---------------------------------------------------- */
  /* Studied counts need the SRS map (loaded above) — one cheap pass over the index. */
  const studiedBySubject = {};
  for (const entry of loader.getIndexEntries()) {
    if (!srsMap.has(entry.i)) continue;
    const subjects = Array.isArray(entry.s) ? entry.s : [];
    for (const s of subjects) studiedBySubject[s] = (studiedBySubject[s] || 0) + 1;
  }
  const totalsBySubject = state.stats?.bySubject || {};

  const subjectRows = el('div', { class: 'subject-rows' });
  for (const subject of ['General', 'Airframe', 'Powerplant']) {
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
            onclick: () => go(ctx, 'flashcards', { subject }),
          }),
          el('button', {
            class: 'btn btn--sm btn--ghost',
            type: 'button',
            text: '검색',
            onclick: () => go(ctx, 'search', { subject }),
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

  /* --- ATA chapter breakdown -------------------------------------------------- */
  const byAta = state.stats?.byAta || {};
  const chapterNames = new Map(
    (loader.getTaxonomy().chapters || []).map((c) => [c.code, c])
  );
  const ataEntries = Object.entries(byAta).sort(([a], [b]) => a.localeCompare(b));

  if (ataEntries.length) {
    const details = el('details', { class: 'ata-details', open: true }, [
      el('summary', {}, [
        el('span', { text: `ATA 챕터 ${ataEntries.length}개 커버` }),
        el('span', { class: 'u-subtle', text: ' (클릭하면 해당 챕터 검색)' }),
      ]),
      el(
        'div',
        { class: 'ata-grid' },
        ataEntries.map(([code, count]) => {
          const chapter = chapterNames.get(code);
          const name = chapter ? chapter.nameKo || chapter.nameEn : '';
          return el(
            'button',
            {
              class: 'ata-item',
              type: 'button',
              title: chapter ? `${code} ${chapter.nameEn || ''}` : code,
              onclick: () => go(ctx, 'search', { ataChapter: code }),
            },
            [
              el('span', { class: 'ata-item__code u-mono', text: code }),
              el('span', { class: 'ata-item__name', text: name }),
              el('span', { class: 'ata-item__count', text: fmt(count) }),
            ]
          );
        })
      ),
    ]);

    root.appendChild(
      el('div', { class: 'card' }, [
        el('div', { class: 'card__head' }, [
          el('span', { class: 'card__title', text: 'ATA 챕터 분포' }),
        ]),
        el('div', { class: 'card__body' }, [details]),
      ])
    );
  }

  /* --- Engine status (compact) -------------------------------------------------- */
  root.appendChild(
    el('div', { class: 'card' }, [
      el('div', { class: 'card__head' }, [
        el('span', { class: 'card__title', text: '엔진 상태' }),
        badge(state.available ? '데이터 준비됨' : '데이터 없음', state.available ? 'badge--success' : 'badge--warn'),
      ]),
      el('div', { class: 'card__body' }, [
        el('dl', { class: 'kv-list' }, [
          el('dt', { text: '로컬 인덱스' }),
          el('dd', { text: `${fmt(state.totalWords)} 항목` }),
          el('dt', { text: '데이터 버전' }),
          el('dd', { text: state.manifest?.version || '—' }),
          el('dt', { text: '청크' }),
          el('dd', { text: `${fmt(state.chunkCount)}개 / 메모리 캐시 ${fmt(state.cachedChunks)}개` }),
        ]),
      ]),
    ])
  );
}