/* ==========================================================================
   A&P Vocab — Quiz View (#/quiz)
   ---------------------------------------------------------------------------
   4-mode multiple-choice trainer (영→한 / 한→영 / 영영정의→단어 / 약어 풀이)
   with subject/ATA/tier filters, wrong-notes-only mode, instant feedback with
   a full explanation, wrong-note recording, daily stats and a summary screen
   with "오답만 다시 풀기".
   v1.14.0: the summary gains a 🏠 홈으로 shortcut and records today's
   completion in STORE.META (`todayQuizStatus`) so Home can show the 퀴즈
   step as 완료 — no DB_VERSION / SCHEMA_VERSION bump needed.
   ========================================================================== */

import * as store from '../db/store.js';
import * as loader from '../data/loader.js';
import * as quiz from '../engine/quiz.js';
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
  onKey,
  tap,
  showWordDetail,
} from './shared.js';

const COUNT_CHOICES = [10, 20, 30];

export async function renderQuiz(root, ctx) {
  /* Shared preset store + hash query params (`?ata=ATA%2029&wrongOnly=1`). */
  const preset = consumeRoutePreset(ctx, 'quiz');

  root.appendChild(head('퀴즈', '4지선다 객관식 문제로 실력을 점검하세요. 숫자키 1–4로도 답할 수 있습니다.'));

  const banner = dataBanner(ctx);
  if (banner) root.appendChild(banner);

  if (!loader.isAvailable()) {
    if (loader.getState().status !== loader.STATUS.LOADING) {
      root.appendChild(emptyState('❓', '퀴즈를 만들 단어가 없습니다.', '데이터가 준비되면 퀴즈가 활성화됩니다.'));
    }
    return;
  }

  /* --- Session state -------------------------------------------------------- */
  let session = null;
  let currentQ = 0;
  let answered = false; // current question answered (showing feedback)
  /** Answered questions this session: { q, correct } — feeds the 직전 문제 card. */
  let quizHistory = [];
  /** Slot for the neighbor context bar (lives inside the quiz stage). */
  let neighborSlot = null;
  let lastSetup = {
    mode: quiz.QUIZ_MODES.EN_TO_KO,
    subject: (preset && preset.subject) || 'ALL',
    ataChapter: (preset && preset.ataChapter) || 'ALL',
    tier: (preset && preset.tier) || 'ALL',
    wrongOnly: Boolean(preset && preset.wrongOnly),
    count: 10,
  };

  const stage = el('div', { class: 'quiz-stage' });
  root.appendChild(stage);

  /* ------------------------------------------------------------------ Setup */
  function renderSetup() {
    stage.replaceChildren();

    const modeGrid = el('div', { class: 'quiz-mode-grid' });
    for (const mode of quiz.MODE_LIST) {
      const meta = quiz.MODE_LABELS[mode];
      const btn = el('button', {
        class: `quiz-mode ${lastSetup.mode === mode ? 'is-active' : ''}`,
        type: 'button',
        onclick: () => {
          lastSetup.mode = mode;
          renderSetup();
        },
      }, [
        el('strong', { text: meta.ko }),
        el('span', { class: 'u-subtle', text: meta.en }),
      ]);
      modeGrid.appendChild(btn);
    }

    const filterBar = createFilterBar({
      initial: {
        subject: lastSetup.subject,
        ataChapter: lastSetup.ataChapter,
        tier: lastSetup.tier,
      },
      showType: false,
      showStudyStatus: false,
      onChange: (values) => {
        lastSetup.subject = values.subject;
        lastSetup.ataChapter = values.ataChapter;
        lastSetup.tier = values.tier;
      },
    });

    const wrongLabel = el('label', { class: 'switch' }, [
      el('input', {
        type: 'checkbox',
        checked: lastSetup.wrongOnly || undefined,
        onchange: (event) => {
          lastSetup.wrongOnly = event.target.checked;
        },
      }),
      el('span', { text: '오답 노트만 풀기' }),
    ]);

    const countRow = el('div', { class: 'u-row quiz-count-row' });
    for (const count of COUNT_CHOICES) {
      const btn = el('button', {
        class: `btn ${lastSetup.count === count ? 'btn--primary' : ''}`,
        type: 'button',
        text: `${count}문항`,
        onclick: () => {
          lastSetup.count = count;
          renderSetup();
        },
      });
      countRow.appendChild(btn);
    }

    const startBtn = el('button', {
      class: 'btn btn--primary btn--block',
      type: 'button',
      text: '퀴즈 시작',
    });
    startBtn.addEventListener('click', () => startQuiz());

    stage.appendChild(
      el('div', { class: 'card' }, [
        el('div', { class: 'card__head' }, [
          el('span', { class: 'card__title', text: '퀴즈 설정' }),
        ]),
        el('div', { class: 'card__body u-stack' }, [
          el('div', { class: 'field' }, [
            el('label', { text: '모드' }),
            modeGrid,
          ]),
          filterBar.root,
          el('div', { class: 'field' }, [el('label', { text: '문항 수' }), countRow]),
          el('div', {}, [wrongLabel]),
          startBtn,
        ]),
      ])
    );

    root.focus({ preventScroll: true });
  }

  /* ----------------------------------------------------------------- Playing */
  async function startQuiz() {
    let entries = loader.getIndexEntries();

    if (lastSetup.wrongOnly) {
      const wrongNotes = await store.getAllWrongNotes().catch(() => new Map());
      const ids = new Set(wrongNotes.keys());
      entries = entries.filter((e) => ids.has(e.i));
      if (!entries.length) {
        ctx.toast('오답 노트가 비어 있습니다.', 'info');
        return;
      }
    }

    stage.replaceChildren(
      el('div', { class: 'empty-state' }, [
        el('span', { class: 'spinner' }),
        el('div', { class: 'empty-state__title', text: '문제를 만들고 있습니다…' }),
      ])
    );

    try {
      session = await quiz.generateQuiz({
        indexEntries: entries,
        mode: lastSetup.mode,
        count: lastSetup.count,
        subject: lastSetup.subject,
        ataChapter: lastSetup.ataChapter,
        tier: lastSetup.tier,
        loadWords: (ids) => loader.getWordsByIds(ids),
      });
    } catch (err) {
      stage.replaceChildren(
        el('div', { class: 'banner banner--danger', text: `퀴즈 생성 실패: ${err.message}` })
      );
      return;
    }

    if (!session.questions.length) {
      renderSetup();
      ctx.toast(session.notice || '문제를 만들 수 없습니다. 필터를 넓혀 보세요.', 'warn', 4200);
      return;
    }

    currentQ = 0;
    answered = false;
    quizHistory = [];
    renderQuestion();
  }

  function renderQuestion() {
    stage.replaceChildren();
    const q = session.questions[currentQ];
    const summary = quiz.summarize(session);

    /* Header: progress + score */
    const header = el('div', { class: 'quiz-header' }, [
      el('span', { class: 'quiz-header__progress', text: `Q ${currentQ + 1} / ${session.count}` }),
      el('span', { class: 'badge badge--accent', text: `정답 ${summary.correct}` }),
      el('span', { class: 'badge badge--outline', text: quiz.MODE_LABELS[session.mode].ko }),
    ]);
    const bar = el('div', { class: 'progress' }, [
      el('div', {
        class: 'progress__bar',
        style: `width:${Math.round((currentQ / session.count) * 100)}%`,
      }),
    ]);

    /* Prompt card */
    const prompt = el('div', { class: 'quiz-prompt' }, [
      el('span', { class: 'quiz-prompt__label', text: q.prompt.label }),
      el('div', { class: 'quiz-prompt__primary', text: q.prompt.primary || '' }),
      q.prompt.secondary
        ? el('div', { class: 'quiz-prompt__secondary u-subtle', text: q.prompt.secondary })
        : null,
    ]);

    /* Options */
    const optionList = el('div', { class: 'quiz-options' });
    q.options.forEach((option, index) => {
      const btn = el('button', {
        class: 'quiz-option',
        type: 'button',
        dataset: { index: String(index) },
      }, [
        el('span', { class: 'quiz-option__key', text: String(index + 1) }),
        el('span', { class: 'quiz-option__text' }, [
          el('span', { class: 'quiz-option__main', text: option.text || '' }),
          option.sub ? el('span', { class: 'quiz-option__sub u-subtle', text: option.sub }) : null,
        ]),
      ]);
      btn.addEventListener('click', () => choose(index));
      optionList.appendChild(btn);
    });

    neighborSlot = el('div', { class: 'quiz-neighbor' });
    stage.append(header, bar, prompt, optionList, neighborSlot);
    renderNeighbors();
    root.focus({ preventScroll: true });
  }

  /* ------------------------------------------------------- Neighbor bar */

  /**
   * Spoiler-safe preview of the upcoming question, per mode:
   * en-to-ko → English term · ko-to-en → Korean meaning · acronym → acronym
   * · def-to-term → ATA chapter + subjects only (never the term).
   */
  function spoilerPreview(q) {
    const meta = (q && q.meta) || {};
    switch (session.mode) {
      case quiz.QUIZ_MODES.KO_TO_EN:
        return meta.koMeaning || '';
      case quiz.QUIZ_MODES.DEF_TO_TERM: {
        const bits = [meta.ataChapter, ...(Array.isArray(meta.subjects) ? meta.subjects : [])].filter(
          Boolean
        );
        return bits.join(' · ');
      }
      default:
        // en-to-ko and acronym both show the English term safely.
        return meta.term || '';
    }
  }

  function renderNeighbors() {
    if (!neighborSlot || !session) return;

    const last = quizHistory.length ? quizHistory[quizHistory.length - 1] : null;
    const nextQ =
      currentQ + 1 < session.questions.length ? session.questions[currentQ + 1] : null;

    const prev = last
      ? {
          term: (last.q.meta && last.q.meta.term) || last.q.wordId,
          sub: (last.q.meta && last.q.meta.koMeaning) || '',
          badge: last.correct ? badge('정답', 'badge--success') : badge('오답', 'badge--danger'),
          onClick: () => showWordDetail(ctx, last.q.wordId),
        }
      : null;

    const next = nextQ
      ? {
          term: spoilerPreview(nextQ),
          badge: ataBadge(nextQ.meta && nextQ.meta.ataChapter),
          hint: answered ? '클릭해 다음 문제로' : '클릭해 건너뛰기(나중에 풀기)',
          onClick: () => {
            if (answered) advanceFromFeedback();
            else deferCurrentQuestion();
          },
        }
      : null;

    neighborSlot.replaceChildren(
      createNeighborBar({
        prevLabel: '직전 문제',
        nextLabel: '다음 문제',
        prev,
        next,
        prevEmpty: '직전 문제 없음',
        nextEmpty: '마지막 문제입니다',
      })
    );
  }

  /**
   * Skips the current unanswered question by moving it to the END of
   * session.questions. `session.answered` is keyed by position and only ever
   * holds positions < currentQ (the user never goes back), so existing answer
   * records stay perfectly aligned; `q.index` is renumbered afterwards.
   */
  function deferCurrentQuestion() {
    const questions = session.questions;
    if (answered || currentQ + 1 >= questions.length) return;
    const [deferred] = questions.splice(currentQ, 1);
    questions.push(deferred);
    questions.forEach((item, i) => {
      item.index = i;
    });
    ctx.toast('모르는 문제를 뒤로 보냈습니다 (나중에 다시 출제)', 'info');
    answered = false;
    renderQuestion();
  }

  /** Leaves the feedback screen: summary when done, otherwise the next question. */
  function advanceFromFeedback() {
    answered = false;
    if (currentQ >= session.count - 1 || quiz.summarize(session).finished) {
      renderSummary();
    } else {
      currentQ += 1;
      renderQuestion();
    }
  }

  async function choose(index) {
    if (answered || !session) return;
    answered = true;

    const q = session.questions[currentQ];
    const result = quiz.checkAnswer(session, currentQ, index);

    /* Remember it for the 직전 문제 neighbor card (정답/오답 badge). */
    quizHistory.push({ q, correct: result.correct });

    /* Persist wrong answers + daily stats. */
    try {
      await store.bumpDailyStats(store.todayKey(), {
        quizCorrect: result.correct ? 1 : 0,
        quizTotal: 1,
      });
      if (!result.correct) {
        await store.recordWrong(q.wordId, session.mode);
      }
    } catch (_) {
      /* storage failure must not break the quiz */
    }
    if (typeof ctx.refreshBadge === 'function') ctx.refreshBadge();

    /* Paint feedback. */
    const optionList = stage.querySelector('.quiz-options');
    if (optionList) {
      optionList.querySelectorAll('.quiz-option').forEach((btn, i) => {
        btn.disabled = true;
        if (i === q.answerIndex) btn.classList.add('is-correct');
        if (i === index && !result.correct) btn.classList.add('is-wrong');
        if (i !== q.answerIndex && i !== index) btn.classList.add('is-dim');
      });
    }

    /* Explanation + next button. */
    const isLast = currentQ >= session.count - 1;
    const nextBtn = el('button', {
      class: 'btn btn--primary btn--block',
      type: 'button',
      text: isLast ? '결과 보기 (Enter)' : '다음 문제 (Enter)',
    });
    tap(nextBtn, () => advanceFromFeedback());

    const feedback = el('div', {
      class: `quiz-feedback ${result.correct ? 'quiz-feedback--correct' : 'quiz-feedback--wrong'}`,
    }, [
      el('strong', {
        text: result.correct ? '정답입니다! 🎉' : '아쉬워요 — 오답 노트에 담았습니다.',
      }),
    ]);

    const explainSlot = el('div', { class: 'u-row' }, [
      el('span', { class: 'spinner' }),
      el('span', { class: 'u-subtle', text: '해설 불러오는 중…' }),
    ]);
    feedback.appendChild(explainSlot);

    const meta = q.meta || {};
    feedback.appendChild(
      el('div', { class: 'u-row' }, [
        meta.term ? el('strong', { text: meta.term }) : null,
        meta.expansion ? el('span', { class: 'u-subtle', text: meta.expansion }) : null,
      ])
    );

    stage.appendChild(feedback);
    stage.appendChild(nextBtn);
    if (neighborSlot) {
      /* Move the neighbor strip below the feedback area and refresh it:
         the left card now shows the question just answered (정답/오답). */
      stage.appendChild(neighborSlot);
      renderNeighbors();
    }

    /* Full record for the explanation (koMeaning, expansion, definition, examples). */
    try {
      const record = await loader.getWordById(q.wordId);
      if (!feedback.isConnected) return;
      explainSlot.replaceChildren(
        wordBadges(record || { s: meta.subjects, a: meta.ataChapter, y: meta.type, r: meta.tier }),
        wordDetailBody(
          record || {
            koMeaning: meta.koMeaning,
            enDefinition: meta.definition,
            expansion: meta.expansion,
            type: meta.type,
          }
        ),
        renderExplanationBookmark(q.wordId)
      );
    } catch (_) {
      explainSlot.replaceChildren(
        el('span', { class: 'u-subtle', text: '해설을 불러오지 못했습니다.' })
      );
    }

    root.focus({ preventScroll: true });
  }

  function renderExplanationBookmark(wordId) {
    const btn = el('button', {
      class: 'btn btn--sm btn--ghost',
      type: 'button',
      text: '☆ 북마크',
    });
    store.isBookmarked(wordId).then((on) => {
      if (on) {
        btn.textContent = '★ 북마크 해제';
        btn.classList.add('is-on');
      }
    }).catch(() => {});
    btn.addEventListener('click', async () => {
      try {
        const on = await store.toggleBookmark(wordId);
        btn.textContent = on ? '★ 북마크 해제' : '☆ 북마크';
        btn.classList.toggle('is-on', on);
      } catch (err) {
        ctx.toast(`북마크 실패: ${err.message}`, 'danger');
      }
    });
    return btn;
  }

  /* ---------------------------------------------------------------- Summary */

  /**
   * Persists Today's completed quiz session in STORE.META under
   * `todayQuizStatus` so Home can show the 퀴즈 step as 완료 without any
   * DB_VERSION / SCHEMA_VERSION bump (meta rides along in JSON backup).
   * Best-effort — a storage hiccup only means Home misses the badge.
   * @param {{total:number, correct:number, accuracy:number}} summary
   */
  async function persistTodayQuizStatus(summary) {
    try {
      await store.setSetting('todayQuizStatus', {
        date: store.todayKey(),
        completed: true,
        total: summary.total,
        correct: summary.correct,
        accuracy: summary.accuracy,
        updatedAt: new Date().toISOString(),
      });
    } catch (_) {
      /* best-effort */
    }
  }

  function renderSummary() {
    stage.replaceChildren();
    const summary = quiz.summarize(session);
    const accuracy = summary.accuracy;

    /* The session ran to its end — record Today's quiz completion for Home. */
    persistTodayQuizStatus(summary);

    const ring = el('div', {
      class: 'quiz-ring',
      style: `--quiz-accuracy:${accuracy}`,
    }, [
      el('span', { class: 'quiz-ring__value', text: `${accuracy}%` }),
      el('span', { class: 'quiz-ring__label u-subtle', text: '정답률' }),
    ]);

    const missed = summary.wrongWordIds;
    const missedList = el('div', { class: 'quiz-missed' });

    if (missed.length) {
      loader
        .getWordsByIds(missed)
        .then((records) => {
          const byId = new Map((records || []).map((r) => [String(r.id), r]));
          missedList.replaceChildren(
            ...missed.map((id) => {
              const record = byId.get(id);
              const row = el('button', {
                class: 'quiz-missed__row',
                type: 'button',
                onclick: () => showWordDetail(ctx, id),
              }, [
                el('strong', { text: record ? record.term : id }),
                el('span', { class: 'u-subtle', text: record ? record.koMeaning || '' : '' }),
              ]);
              return row;
            })
          );
        })
        .catch(() => {});
    }

    const actions = el('div', { class: 'u-row' }, [
      missed.length
        ? el('button', {
            class: 'btn btn--amber',
            type: 'button',
            text: `오답만 다시 풀기 (${missed.length})`,
            onclick: () => retryWrong(missed),
          })
        : null,
      el('button', {
        class: 'btn btn--primary',
        type: 'button',
        text: '새 퀴즈 시작',
        onclick: () => {
          session = null;
          renderSetup();
        },
      }),
      el('button', {
        class: 'btn btn--home',
        type: 'button',
        text: '🏠 홈으로',
        onclick: () => ctx.router.navigate('dashboard'),
      }),
      el('button', {
        class: 'btn btn--ghost',
        type: 'button',
        text: '설정으로',
        onclick: () => ctx.router.navigate('settings'),
      }),
    ]);

    stage.appendChild(
      el('div', { class: 'card quiz-summary' }, [
        el('div', { class: 'card__body u-stack u-center' }, [
          el('h2', { text: accuracy >= 80 ? '훌륭합니다! ✈️' : accuracy >= 50 ? '좋아요, 조금만 더!' : '계속 연습해 봐요 💪' }),
          ring,
          el('div', { class: 'u-row u-center' }, [
            badge(`총 ${summary.total}문항`, 'badge--outline'),
            badge(`정답 ${summary.correct}`, 'badge--success'),
            badge(`오답 ${summary.incorrect}`, summary.incorrect ? 'badge--danger' : 'badge--outline'),
          ]),
          missed.length
            ? el('div', { class: 'u-stack' }, [
                el('span', { class: 'card__title u-center', text: '틀린 단어' }),
                missedList,
              ])
            : el('div', { class: 'banner banner--success', text: '틀린 단어가 없습니다. 완벽합니다!' }),
          actions,
        ]),
      ])
    );

    root.focus({ preventScroll: true });
  }

  async function retryWrong(wrongIds) {
    const ids = new Set(wrongIds);
    const entries = loader.getIndexEntries().filter((e) => ids.has(e.i));
    if (!entries.length) {
      ctx.toast('다시 풀 단어가 없습니다.', 'info');
      return;
    }

    stage.replaceChildren(
      el('div', { class: 'empty-state' }, [
        el('span', { class: 'spinner' }),
        el('div', { class: 'empty-state__title', text: '오답 문제를 만들고 있습니다…' }),
      ])
    );

    try {
      session = await quiz.generateQuiz({
        indexEntries: entries,
        mode: lastSetup.mode,
        count: Math.max(entries.length, 4),
        subject: lastSetup.subject,
        ataChapter: lastSetup.ataChapter,
        tier: lastSetup.tier,
        loadWords: (ids2) => loader.getWordsByIds(ids2),
      });
    } catch (err) {
      ctx.toast(`퀴즈 생성 실패: ${err.message}`, 'danger');
      renderSummary();
      return;
    }

    if (!session.questions.length) {
      ctx.toast(session.notice || '오답 문제를 만들 수 없습니다.', 'warn', 4200);
      renderSummary();
      return;
    }

    currentQ = 0;
    answered = false;
    quizHistory = [];
    renderQuestion();
  }

  /* --------------------------------------------------------------- Keyboard */
  root.tabIndex = -1;
  onKey(root, (event) => {
    if (!session || !session.questions.length) return;

    if (event.key === 'Enter' && answered) {
      // Click the visible "다음 문제 / 결과 보기" button.
      const buttons = Array.from(stage.querySelectorAll('button.btn--primary.btn--block'));
      const target = buttons[buttons.length - 1];
      if (target) {
        event.preventDefault();
        target.click();
      }
      return;
    }

    if (!answered && ['1', '2', '3', '4'].includes(event.key)) {
      const index = Number(event.key) - 1;
      const q = session.questions[currentQ];
      if (q && index < q.options.length) {
        event.preventDefault();
        choose(index);
      }
    }
  });

  renderSetup();
}