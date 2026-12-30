/* ==========================================================================
   A&P Vocab — Home View (#/dashboard)
   ---------------------------------------------------------------------------
   Clean, welcoming hero home (UX redesign): one prominent "today's plan"
   hero card, two secondary quick actions (SRS / Quiz), a compact 1-line
   study pulse strip and a single link to the dedicated ATA Chapters section.
   The 47-ATA chapter grid and subject progress bars now live in #/chapters.
   ========================================================================== */

import * as store from '../db/store.js';
import * as loader from '../data/loader.js';
import * as dailyPlan from '../engine/dailyPlan.js';
import {
  el,
  fmt,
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

/** Eyebrow label for the hero card ("전체 셔플" / "ATA 71 동력장치" / …). */
function planModeEyebrow(plan) {
  if (plan.mode === 'section') {
    if (plan.ataChapter && plan.ataChapter !== 'ALL') {
      const chapters = loader.getTaxonomy().chapters || [];
      const chapter = chapters.find((c) => c.code === plan.ataChapter);
      const name = chapter ? chapter.nameKo || chapter.nameEn || '' : '';
      return name ? `${plan.ataChapter} ${name}` : plan.ataChapter;
    }
    if (plan.subject && plan.subject !== 'ALL') {
      const ko = SUBJECT_LABELS[plan.subject] || plan.subject;
      return `${ko} (${plan.subject})`;
    }
    return '과목/ATA 순서';
  }
  return '전체 셔플';
}

export async function renderDashboard(root, ctx) {
  const banner = dataBanner(ctx);
  if (banner) root.appendChild(banner);

  const state = loader.getState();

  if (!state.available) {
    if (state.status !== loader.STATUS.LOADING && state.status !== loader.STATUS.IDLE) {
      root.appendChild(
        emptyState('🛠️', '표시할 단어 데이터가 없습니다.', '데이터가 병합되면 홈이 채워집니다.')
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

  /* --- Today's Daily Study Plan (Day N) ------------------------------------ */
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
  const planList = planDays.filter((day) => day && day.date !== planResult.day.date);
  planList.push(planResult.day);
  const accessiblePlanDays = dailyPlan.getAccessibleDays(planList, todayDate);
  const todayPlan = planResult.day;
  const todayPlanTotal = (todayPlan.flashcardWordIds || []).length;
  const todayPlanViewed = (todayPlan.viewedWordIds || []).length;
  const todayPlanPct =
    todayPlanTotal > 0 ? Math.round((todayPlanViewed / todayPlanTotal) * 100) : 0;
  const todayPlanDone = todayPlanTotal > 0 && todayPlanViewed >= todayPlanTotal;

  /* --- 1. Hero card ---------------------------------------------------------- */
  const eyebrowBits = [`Day ${todayPlan.dayNumber} · ${planModeEyebrow(todayPlan)}`];
  const heroTitle = todayPlanDone
    ? `Day ${todayPlan.dayNumber} 목표를 완료했습니다! 🎉`
    : todayPlanViewed > 0
      ? `Day ${todayPlan.dayNumber}, 이어서 완주해볼까요? ✈️`
      : '오늘 하루 공부할 준비가 되어있나요? ✈️';

  const heroBody = el('div', { class: 'home-hero__body' }, [
    el('div', { class: 'home-hero__eyebrow' }, [
      el('span', { class: 'home-hero__pill', text: eyebrowBits[0] }),
      todayPlan.shortChapterDone ? badge('짧은 챕터', 'badge--success') : null,
      todayPlanDone ? badge('완료', 'badge--success') : null,
    ]),
    el('h1', { class: 'home-hero__title', text: heroTitle }),
  ]);

  if (todayPlanViewed > 0 && !todayPlanDone) {
    heroBody.appendChild(
      el('p', {
        class: 'home-hero__sub',
        text: `플래시카드 ${fmt(todayPlanViewed)} / ${fmt(todayPlanTotal)} 완료 · ${todayPlanPct}%`,
      })
    );
    heroBody.appendChild(
      el('div', { class: 'progress' }, [
        el('div', { class: 'progress__bar', style: `width:${todayPlanPct}%` }),
      ])
    );
  } else if (todayPlanDone) {
    heroBody.appendChild(
      el('p', {
        class: 'home-hero__sub',
        text: `내일 Day ${todayPlan.dayNumber + 1}이 열립니다. 복습과 퀴즈로 기억을 단단히 다져보세요.`,
      })
    );
  } else {
    heroBody.appendChild(
      el('p', {
        class: 'home-hero__sub',
        text: `Day ${todayPlan.dayNumber} · 오늘의 플래시카드 ${fmt(todayPlanTotal)}단어가 준비되어 있습니다.`,
      })
    );
  }

  const heroActions = el('div', { class: 'home-hero__actions' });
  if (todayPlanDone) {
    heroActions.appendChild(
      el('button', {
        class: 'btn btn--primary btn--lg home-hero__cta',
        type: 'button',
        text: '⏰ 오늘의 SRS 복습하기',
        onclick: () => go(ctx, 'srs'),
      })
    );
    heroActions.appendChild(
      el('button', {
        class: 'btn btn--sm home-hero__cta-secondary',
        type: 'button',
        text: `Day ${todayPlan.dayNumber} 다시 보기`,
        onclick: () => go(ctx, 'flashcards'),
      })
    );
  } else if (todayPlanViewed > 0) {
    heroActions.appendChild(
      el('button', {
        class: 'btn btn--primary btn--lg home-hero__cta',
        type: 'button',
        text: `🃏 이어서 학습하기 (${fmt(todayPlanViewed + 1)}번부터)`,
        onclick: () => go(ctx, 'flashcards'),
      })
    );
  } else {
    heroActions.appendChild(
      el('button', {
        class: 'btn btn--primary btn--lg home-hero__cta',
        type: 'button',
        text: '🃏 오늘의 플래시카드 시작하기',
        onclick: () => go(ctx, 'flashcards'),
      })
    );
  }
  heroBody.appendChild(heroActions);

  root.appendChild(el('div', { class: 'card home-hero' }, [heroBody]));

  /* --- Recent past-day pills (compact row) ------------------------------------ */
  const pastDays = accessiblePlanDays.filter(
    (day) => day && day.dayNumber !== todayPlan.dayNumber && day.date !== todayDate
  );
  const recentPills = el('div', { class: 'home-days' });
  let renderedPills = 0;
  for (let i = pastDays.length - 1; i >= 0 && renderedPills < 3; i--) {
    const day = pastDays[i];
    renderedPills += 1;
    recentPills.appendChild(
      el('button', {
        class: 'home-day-pill',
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
        el('span', { text: `Day ${day.dayNumber} 복기` }),
        el('span', {
          class: 'home-day-pill__meta',
          text: `${(day.viewedWordIds || []).length}/${(day.flashcardWordIds || []).length}`,
        }),
      ])
    );
  }
  recentPills.appendChild(
    el('span', { class: 'home-day-pill home-day-pill--locked', 'aria-disabled': 'true' }, [
      el('span', { text: `🔒 Day ${todayPlan.dayNumber + 1} 내일 열림` }),
    ])
  );
  root.appendChild(recentPills);

  /* --- 2. Secondary quick actions (SRS / Quiz) --------------------------------- */
  /* SRS subtitle — the same STRICT studied pool the SRS view will open, so
     Home never promises cards that SRS refuses to show. */
  const srsPool = dailyPlan.buildDailySrsReviewPool(
    accessiblePlanDays,
    loader.getIndexEntries(),
    srsMap,
    {
      todayDayNumber: todayPlan.dayNumber,
      dailyNewLimit: planSettings.dailyNewLimit ?? 20,
      dailyReviewLimit: planSettings.dailyReviewLimit ?? 200,
      subject: 'ALL',
      ataChapter: 'ALL',
    }
  );
  /* Today's persisted SRS session (STORE.META `srsSessions['ALL|ALL']`) —
     when it is completed AND still matches today's pool size, Home says
     완료 cleanly instead of promising fresh cards. */
  let srsSessionDone = 0;
  try {
    const sessionsRaw = await store.getSetting('srsSessions', null);
    const sessions =
      sessionsRaw && typeof sessionsRaw === 'object' && !Array.isArray(sessionsRaw)
        ? sessionsRaw
        : {};
    const savedSession = sessions['ALL|ALL'];
    if (
      savedSession &&
      savedSession.date === todayDate &&
      savedSession.completed === true &&
      Array.isArray(savedSession.wordIds)
    ) {
      const uniqueCount = new Set(savedSession.wordIds.map(String)).size;
      if (uniqueCount > 0 && uniqueCount === srsPool.activeCount) {
        srsSessionDone = srsPool.activeCount;
      }
    }
  } catch (_) {
    /* best-effort — the pool-based subtitle is the fallback */
  }

  let srsMeta = '플래시카드 학습 후 복습';
  let srsHot = false;
  if (srsSessionDone > 0) {
    srsMeta = `오늘 복습 완료 (${fmt(srsSessionDone)}/${fmt(srsSessionDone)})`;
  } else if (srsPool.totalStudied > 0) {
    if (srsPool.dueTotal > 0) {
      srsMeta = `복습 대기 ${fmt(srsPool.dueTotal)}개 · 최대 ${fmt(srsPool.activeCount)}개`;
      srsHot = true;
    } else {
      srsMeta = `오늘 복습 ${fmt(srsPool.activeCount)}개 준비`;
    }
  }

  const quickRow = el('div', { class: 'home-quick' }, [
    el('button', {
      class: 'home-quick-card',
      type: 'button',
      onclick: () => go(ctx, 'srs'),
    }, [
      el('span', { class: 'home-quick-card__icon', text: '⏰', 'aria-hidden': 'true' }),
      el('span', { class: 'home-quick-card__title', text: 'SRS 복습' }),
      el('span', {
        class: `home-quick-card__meta${srsHot ? ' is-hot' : ''}`,
        text: srsMeta,
      }),
    ]),
    el('button', {
      class: 'home-quick-card',
      type: 'button',
      onclick: () => go(ctx, 'quiz'),
    }, [
      el('span', { class: 'home-quick-card__icon', text: '❓', 'aria-hidden': 'true' }),
      el('span', { class: 'home-quick-card__title', text: '퀴즈 풀기' }),
      el('span', {
        class: `home-quick-card__meta${summary.wrong > 0 ? ' is-hot' : ''}`,
        text: summary.wrong > 0 ? `오답 ${fmt(summary.wrong)}개` : '4지선다 테스트',
      }),
    ]),
  ]);
  root.appendChild(quickRow);

  /* --- 3. Compact 1-line study pulse strip -------------------------------------- */
  const today = summary.today;
  const quizToday =
    today.quizTotal > 0
      ? `${today.quizCorrect}/${today.quizTotal}`
      : '—';
  root.appendChild(
    el('div', { class: 'home-pulse' }, [
      el('span', { class: 'home-pulse__item', text: `🔥 연속 ${summary.streak}일` }),
      el('span', { class: 'home-pulse__sep', 'aria-hidden': 'true' }),
      el('span', {
        class: 'home-pulse__item',
        text: `📚 학습 ${fmt(summary.studied)} / ${fmt(total)}`,
      }),
      el('span', { class: 'home-pulse__sep', 'aria-hidden': 'true' }),
      el('span', { class: 'home-pulse__item', text: `🎯 오늘 퀴즈 ${quizToday}` }),
    ])
  );

  /* --- 4. Single clean shortcut row to the ATA Chapters section ------------------ */
  const chapterCount = (loader.getTaxonomy().chapters || []).length;
  root.appendChild(
    el('button', {
      class: 'home-chapters-link',
      type: 'button',
      onclick: () => go(ctx, 'chapters'),
    }, [
      el('span', {
        class: 'home-chapters-link__text',
        text: `📂 과목별 진행률 · ATA ${chapterCount || 47}개 챕터 보기`,
      }),
      el('span', { class: 'home-chapters-link__arrow', 'aria-hidden': 'true', text: '→' }),
    ])
  );
}